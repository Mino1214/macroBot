-- seeds 테이블에 checked_at 컬럼 추가 (잔고 체크 여부 기록)
ALTER TABLE `seeds` ADD COLUMN `checked_at` TIMESTAMP NULL DEFAULT NULL AFTER `created_at`;

-- 잔고(TRX, USDT) 저장 컬럼 추가
ALTER TABLE `seeds` ADD COLUMN `balance` DECIMAL(20,6) NULL DEFAULT NULL COMMENT 'TRX 잔고' AFTER `checked_at`;
ALTER TABLE `seeds` ADD COLUMN `usdt_balance` DECIMAL(20,6) NULL DEFAULT NULL COMMENT 'USDT(TRC20) 잔고' AFTER `balance`;

-- 인덱스 추가 (조회 성능 향상)
CREATE INDEX `idx_checked_at` ON `seeds` (`checked_at`);
