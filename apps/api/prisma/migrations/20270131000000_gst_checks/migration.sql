-- What somebody saw on the GST portal for a party's GSTIN, and the HSN length a company asks of itself.

ALTER TABLE party
  ADD COLUMN gstin_status text CHECK (gstin_status IN ('active', 'suspended', 'cancelled')),
  ADD COLUMN gstin_checked_on date,
  ADD COLUMN gstin_legal_name text CHECK (length(gstin_legal_name) <= 200),
  ADD CHECK ((gstin_status IS NULL) = (gstin_checked_on IS NULL)),
  ADD CHECK (gstin_status IS NULL OR gstin IS NOT NULL),
  ADD CHECK (gstin_legal_name IS NULL OR gstin_status IS NOT NULL);

-- Empty: the length is not checked (T16).
ALTER TABLE sales_setting ADD COLUMN hsn_digits smallint CHECK (hsn_digits IN (4, 6));
GRANT UPDATE (hsn_digits) ON sales_setting TO erp_app;
