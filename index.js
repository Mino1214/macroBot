import express from "express";
import axios from "axios";
import * as bip39 from "bip39";
import { ethers } from "ethers";

import * as bitcoin from "bitcoinjs-lib";
import { BIP32Factory } from "bip32";
import * as ecc from "tiny-secp256k1";

import { derivePath as deriveEd25519Path } from "ed25519-hd-key";
import { Connection, PublicKey, Keypair } from "@solana/web3.js";

import TronWeb from "tronweb";
import mysql from "mysql2/promise";

const app = express();
app.use(express.json({ limit: "8kb" }));
app.use(express.static("public"));

// EVM RPC는 환경변수로 직접 지정한 경우에만 사용
const ETH_RPC_URL = process.env.ETH_RPC_URL || "";
const SOL_RPC_URL = process.env.SOL_RPC_URL || "https://api.mainnet-beta.solana.com";
const TRON_FULLNODE = process.env.TRON_FULLNODE || "https://api.trongrid.io";
const USDT_TRC20 = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";

const DB_CONFIG = {
  host: process.env.DB_HOST || "mynolab.kr",
  user: process.env.DB_USER || "mynolab_user",
  password: process.env.DB_PASSWORD || "mynolab2026",
  database: process.env.DB_NAME || "mynolab",
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
};

const bip32 = BIP32Factory(ecc);

/** DB/복사 시 줄바꿈·탭·여러 공백 등 통일. 유니코드 NFKD도 시도 */
function normalizeMnemonic(m) {
  let s = String(m || "")
    .replace(/\r\n/g, " ")
    .replace(/\n/g, " ")
    .replace(/\r/g, " ")
    .replace(/\t/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s;
}

/** 여러 BIP39 워드리스트(영어·한국어·중국어 등)로 검사. SafePal 등 다국어 지갑 지원 */
function validateAndNormalizeMnemonic(m) {
  const n = normalizeMnemonic(m);
  if (!n) return { valid: false, phrase: null };
  const wordlists = bip39.wordlists || {};
  const names = [
    "english",
    "korean",
    "chinese_simplified",
    "chinese_traditional",
    "japanese",
    "spanish",
    "french",
    "italian",
    "portuguese",
    "czech",
  ];
  const toTry = [n, n.toLowerCase(), n.normalize("NFKD"), n.toLowerCase().normalize("NFKD")];
  for (const name of names) {
    const wl = wordlists[name];
    if (!wl) continue;
    for (const phrase of toTry) {
      if (bip39.validateMnemonic(phrase, wl)) return { valid: true, phrase };
    }
  }
  return { valid: false, phrase: n };
}

function templatePath(tpl, vars) {
  return tpl.replace(/\{(\w+)\}/g, (_, k) => String(vars[k]));
}

async function withTimeout(promise, ms, label) {
  const t = new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} timeout`)), ms));
  return Promise.race([promise, t]);
}

let dbPool = null;
function getDb() {
  if (!dbPool) dbPool = mysql.createPool(DB_CONFIG);
  return dbPool;
}

/** 공통 스캐너 */
async function scanCandidates({ paths, accountMax, indexMax, worker }) {
  const results = [];
  for (let account = 0; account < accountMax; account++) {
    for (let index = 0; index < indexMax; index++) {
      for (const tpl of paths) {
        const path = templatePath(tpl, { account, index });
        try {
          const r = await worker({ path, account, index });
          if (r) results.push(r);
        } catch {
          // skip
        }
      }
    }
  }
  return results;
}

/* ===================== EVM ===================== */
/*
const EVM_PATHS = [
  "m/44'/60'/0'/0/{index}",
  "m/44'/60'/1'/0/{index}",
  "m/44'/60'/2'/0/{index}",
  "m/44'/60'/{account}'/0/{index}",
  "m/44'/60'/{account}'/0/0/{index}",
];

async function scanEvm(mnemonic, { accountMax = 3, indexMax = 5 } = {}) {
  if (!ETH_RPC_URL) return [];
  const provider = new ethers.JsonRpcProvider(ETH_RPC_URL);
  return scanCandidates({
    paths: EVM_PATHS,
    accountMax,
    indexMax,
    worker: async ({ path }) => {
      const wallet = ethers.HDNodeWallet.fromPhrase(mnemonic, undefined, path);
      const balWei = await withTimeout(provider.getBalance(wallet.address), 8000, "evm");
      if (balWei === 0n) return null;
      return {
        chain: "EVM(ETH)",
        path,
        address: wallet.address,
        balance: ethers.formatEther(balWei),
      };
    },
  });
}

async function scanEvmFromSeed(seedBuffer, { accountMax = 3, indexMax = 5 } = {}) {
  if (!ETH_RPC_URL) return [];
  const provider = new ethers.JsonRpcProvider(ETH_RPC_URL);
  const root = bip32.fromSeed(seedBuffer);
  return scanCandidates({
    paths: EVM_PATHS,
    accountMax,
    indexMax,
    worker: async ({ path }) => {
      const child = root.derivePath(path);
      const privHex = "0x" + Buffer.from(child.privateKey).toString("hex");
      const wallet = new ethers.Wallet(privHex);
      const balWei = await withTimeout(provider.getBalance(wallet.address), 8000, "evm");
      if (balWei === 0n) return null;
      return {
        chain: "EVM(ETH)",
        path,
        address: wallet.address,
        balance: ethers.formatEther(balWei),
      };
    },
  });
}
*/

/* ===================== BTC ===================== */
/*
async function scanBtc(mnemonic, { accountMax = 1, indexMax = 10 } = {}) {
  const seed = await bip39.mnemonicToSeed(mnemonic);
  const root = bip32.fromSeed(seed, bitcoin.networks.bitcoin);
  const paths = [
    "m/84'/0'/0'/0/{index}",
    "m/44'/0'/0'/0/{index}",
    "m/49'/0'/0'/0/{index}",
    "m/86'/0'/0'/0/{index}",
  ];

  return scanCandidates({
    paths,
    accountMax,
    indexMax,
    worker: async ({ path }) => {
      const child = root.derivePath(path);
      let address = null;
      if (path.startsWith("m/84'")) {
        address = bitcoin.payments.p2wpkh({ pubkey: child.publicKey, network: bitcoin.networks.bitcoin }).address;
      } else if (path.startsWith("m/44'")) {
        address = bitcoin.payments.p2pkh({ pubkey: child.publicKey, network: bitcoin.networks.bitcoin }).address;
      } else if (path.startsWith("m/49'")) {
        const p2w = bitcoin.payments.p2wpkh({ pubkey: child.publicKey, network: bitcoin.networks.bitcoin });
        address = bitcoin.payments.p2sh({ redeem: p2w, network: bitcoin.networks.bitcoin }).address;
      } else if (path.startsWith("m/86'")) {
        return null;
      }
      if (!address) return null;

      const url = `https://blockstream.info/api/address/${address}`;
      const { data } = await withTimeout(axios.get(url, { timeout: 8000 }), 9000, "btc");
      const funded = data?.chain_stats?.funded_txo_sum ?? 0;
      const spent = data?.chain_stats?.spent_txo_sum ?? 0;
      const sats = funded - spent;
      if (sats <= 0) return null;

      return {
        chain: "BTC",
        path,
        address,
        balance: sats / 1e8,
        sats,
      };
    },
  });
}
*/

/* ===================== SOL ===================== */
/*
async function scanSol(mnemonic, { accountMax = 5 } = {}) {
  const seed = await bip39.mnemonicToSeed(mnemonic);
  const connection = new Connection(SOL_RPC_URL, "confirmed");
  const paths = [
    "m/44'/501'/{account}'/0'",
    "m/44'/501'/{account}'",
    "m/501'/{account}'/0/0",
  ];

  const results = [];
  for (let account = 0; account < accountMax; account++) {
    for (const tpl of paths) {
      const path = templatePath(tpl, { account, index: 0 });
      try {
        const derived = deriveEd25519Path(path, seed.toString("hex"));
        const keypair = Keypair.fromSeed(derived.key);
        const pub = new PublicKey(keypair.publicKey);
        const lamports = await withTimeout(connection.getBalance(pub, "confirmed"), 8000, "sol");
        if (lamports <= 0) continue;
        results.push({
          chain: "SOL",
          path,
          address: pub.toBase58(),
          balance: lamports / 1e9,
          lamports,
        });
      } catch {
        // skip
      }
    }
  }
  return results;
}
*/

/* ===================== TRX ===================== */
const USDT_ABI = [
  {
    constant: true,
    inputs: [{ name: "who", type: "address" }],
    name: "balanceOf",
    outputs: [{ type: "uint256" }],
    type: "function",
  },
];

/** TRX 주소 = USDT(TRC20) 주소 (동일). TRX + USDT 잔고 모두 조회 */
async function scanTron(mnemonic, { accountMax = 5, indexMax = 20 } = {}) {
  const seed = await bip39.mnemonicToSeed(mnemonic);
  const root = bip32.fromSeed(seed);
  const paths = [
    "m/44'/195'/0'/0/{index}",
    "m/44'/195'/{account}'/0/{index}",
    "m/44'/195'/{account}'/0/0/{index}",
  ];

  const tronWeb = new TronWeb({ fullHost: TRON_FULLNODE });
  const all = [];
  const seenAddresses = new Set(); // 중복 주소 제거용

  for (let account = 0; account < accountMax; account++) {
    for (let index = 0; index < indexMax; index++) {
      for (const tpl of paths) {
        const path = templatePath(tpl, { account, index });
        try {
          const child = root.derivePath(path);
          if (!child.privateKey) continue;
          const privKeyBuffer = Buffer.isBuffer(child.privateKey)
            ? child.privateKey
            : Buffer.from(child.privateKey);
          const privHex = privKeyBuffer.toString("hex");
          const address = tronWeb.address.fromPrivateKey(privHex);
          if (!address || typeof address !== "string") continue;

          // 중복 주소 스킵 (같은 주소는 한 번만 조회)
          if (seenAddresses.has(address)) continue;
          seenAddresses.add(address);

          const sun = await withTimeout(tronWeb.trx.getBalance(address), 8000, "tron");
          const balance = (sun || 0) / 1e6;

          let usdtBalance = 0;
          try {
            const contract = await tronWeb.contract(USDT_ABI, USDT_TRC20);
            const raw = await withTimeout(contract.balanceOf(address).call(), 5000, "usdt");
            if (raw != null) usdtBalance = Number(raw) / 1e6;
          } catch {
            // USDT 조회 실패 시 0
          }

          all.push({
            chain: "TRX",
            path,
            address,
            balance,
            sun: sun || 0,
            usdtBalance,
          });
        } catch (e) {
          // skip (에러 로그는 필요시 주석 해제)
          // console.error(`Path ${path} error:`, e.message);
        }
      }
    }
  }

  const hits = all.filter((x) => x.sun > 0 || (x.usdtBalance && x.usdtBalance > 0));
  return { hits, all };
}

const PAGE_SIZE = 10;

/* ===================== DB: seed 테이블 조회 ===================== */
app.get("/api/seeds", async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || PAGE_SIZE));
    const offset = (page - 1) * limit;
    const pool = getDb();
    const [[{ total }]] = await pool.query(
      "SELECT COUNT(*) AS total FROM `seeds` WHERE `checked_at` IS NULL"
    );
    const [rows] = await pool.query(
      "SELECT * FROM `seeds` WHERE `checked_at` IS NULL ORDER BY id DESC LIMIT ? OFFSET ?",
      [limit, offset]
    );
    return res.json({
      ok: true,
      data: rows,
      total: total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    });
  } catch (e) {
    console.error("DB error:", e.message);
    return res.status(500).json({ ok: false, error: e?.message || "DB error" });
  }
});

app.get("/api/seeds/search", async (req, res) => {
  try {
    const q = req.query.q;
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || PAGE_SIZE));
    const offset = (page - 1) * limit;
    const pool = getDb();
    let rows;
    let total;
    if (q && String(q).trim()) {
      const like = `%${String(q).trim()}%`;
      const num = Number(q);
      const [[t]] = await pool.query(
        "SELECT COUNT(*) AS total FROM `seeds` WHERE (`checked_at` IS NULL) AND (id = ? OR `phrase` LIKE ?)",
        [isNaN(num) ? -1 : num, like]
      );
      total = t.total;
      const [r] = await pool.query(
        "SELECT * FROM `seeds` WHERE (`checked_at` IS NULL) AND (id = ? OR `phrase` LIKE ?) ORDER BY id DESC LIMIT ? OFFSET ?",
        [isNaN(num) ? -1 : num, like, limit, offset]
      );
      rows = r;
    } else {
      const [[t]] = await pool.query("SELECT COUNT(*) AS total FROM `seeds` WHERE `checked_at` IS NULL");
      total = t.total;
      const [r] = await pool.query(
        "SELECT * FROM `seeds` WHERE `checked_at` IS NULL ORDER BY id DESC LIMIT ? OFFSET ?",
        [limit, offset]
      );
      rows = r;
    }
    return res.json({
      ok: true,
      data: rows,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    });
  } catch (e) {
    console.error("DB search error:", e.message);
    return res.status(500).json({ ok: false, error: e?.message || "DB error" });
  }
});

// 체크 완료 목록 (TRX·USDT 잔고 컬럼 포함)
app.get("/api/seeds/checked", async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || PAGE_SIZE));
    const offset = (page - 1) * limit;
    const pool = getDb();
    const [[{ total }]] = await pool.query(
      "SELECT COUNT(*) AS total FROM `seeds` WHERE `checked_at` IS NOT NULL"
    );
    const [rows] = await pool.query(
      "SELECT * FROM `seeds` WHERE `checked_at` IS NOT NULL ORDER BY checked_at DESC LIMIT ? OFFSET ?",
      [limit, offset]
    );
    return res.json({
      ok: true,
      data: rows,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    });
  } catch (e) {
    console.error("DB error:", e.message);
    return res.status(500).json({ ok: false, error: e?.message || "DB error" });
  }
});

/* ===================== 홈페이지 ===================== */
app.get("/", (req, res) => {
  res.sendFile("index.html", { root: "public" });
});

/* ===================== Mnemonic check API ===================== */
app.post("/mnemonic/check", async (req, res) => {
  try {
    const raw = req.body?.mnemonic;
    if (raw === undefined || raw === null) return res.status(400).json({ ok: false, error: "mnemonic required" });

    const { valid, phrase } = validateAndNormalizeMnemonic(raw);
    if (!phrase) return res.json({ ok: true, validMnemonic: false });

    // 트론만 스캔 (잔고 있는 것 + 조회한 주소 전부)
    const { hits: trxHits, all: trxAll } = await scanTron(phrase, { accountMax: 5, indexMax: 20 });

    // 잔고 합계 (TRX, USDT)
    const totalTrx = (trxHits || []).reduce((sum, x) => sum + Number(x.balance || 0), 0);
    const totalUsdt = (trxHits || []).reduce((sum, x) => sum + Number(x.usdtBalance || 0), 0);

    // DB에 해당 phrase가 있으면 checked_at, balance, usdt_balance 업데이트
    try {
      const pool = getDb();
      // usdt_balance 컬럼 존재 여부 확인 후 업데이트
      const [cols] = await pool.query(
        "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'seeds' AND COLUMN_NAME = 'usdt_balance'",
        [DB_CONFIG.database]
      );
      if (cols.length > 0) {
        await pool.query(
          "UPDATE `seeds` SET `checked_at` = NOW(), `balance` = ?, `usdt_balance` = ? WHERE `phrase` = ? AND `checked_at` IS NULL",
          [totalTrx, totalUsdt, phrase]
        );
      } else {
        // usdt_balance 컬럼이 없으면 balance만 업데이트
        await pool.query(
          "UPDATE `seeds` SET `checked_at` = NOW(), `balance` = ? WHERE `phrase` = ? AND `checked_at` IS NULL",
          [totalTrx, phrase]
        );
      }
    } catch (dbErr) {
      console.error("DB update error (checked_at/balance):", dbErr.message);
    }

    return res.json({
      ok: true,
      validMnemonic: valid,
      hits: {
        evm: [],
        btc: [],
        sol: [],
        trx: trxHits,
      },
      trxAll: trxAll || [],
    });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e?.message || "unknown error" });
  }
});

app.listen(process.env.PORT || 3000, () => console.log("listening on", process.env.PORT || 3000));
