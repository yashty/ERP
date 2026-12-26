-- Micro and small suppliers with a Udyam registration must be paid within 15 days, or the agreed 45 at most.
ALTER TABLE party
  ADD COLUMN msme_size text CHECK (msme_size IN ('micro', 'small')),
  ADD COLUMN udyam_number text,
  -- Days agreed in writing. Without an agreement the law gives 15.
  ADD COLUMN msme_agreed_days integer CHECK (msme_agreed_days BETWEEN 1 AND 45),
  ADD CONSTRAINT party_msme CHECK (msme_size IS NOT NULL OR (udyam_number IS NULL AND msme_agreed_days IS NULL));
