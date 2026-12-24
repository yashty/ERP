import type { ErrorCode } from '@erp/shared';

const STATUS: Record<ErrorCode, number> = {
  validation_failed: 400,
  not_signed_in: 401,
  forbidden: 403,
  not_found: 404,
  csrf_failed: 403,
  idempotency_key_required: 400,
  idempotency_key_reused: 422,
  rate_limited: 429,
  conflict: 409,
  stale_version: 409,
  last_owner: 409,
  already_member: 409,
  already_invited: 409,
  invitation_invalid: 404,
  invitation_wrong_email: 403,
  sign_in_failed: 401,
  link_invalid: 404,
  password_weak: 400,
  series_prefix_taken: 409,
  series_in_use: 409,
  series_needs_default: 409,
  number_date_order: 409,
  number_too_long: 409,
  name_taken: 409,
  sku_taken: 409,
  barcode_taken: 409,
  needs_default: 409,
  file_too_big: 413,
  file_not_excel: 400,
  file_empty: 400,
  file_too_long: 400,
  import_closed: 409,
  export_running: 409,
  export_gone: 410,
  statement_too_long: 422,
  import_has_errors: 409,
  period_closed: 409,
  date_in_future: 400,
  before_books: 400,
  period_order: 409,
  has_problems: 409,
  already_reversed: 409,
  already_settled: 409,
  settles_too_much: 409,
  statement_columns: 400,
  match_differs: 400,
  already_decided: 409,
  own_request: 403,
  account_in_use: 409,
  control_account: 409,
  books_started: 409,
  not_enough_stock: 409,
  not_enough_stock_then: 409,
  item_in_use: 409,
  quantity_left: 409,
  has_later_documents: 409,
  duplicate_bill: 409,
  nothing_to_post: 409,
  total_differs: 409,
  gst_rules_missing: 409,
  gst_rate_missing: 409,
  company_incomplete: 409,
  scheme_not_supported: 409,
  use_credit_note: 409,
  e_document_active: 409,
  too_late_for_gst: 409,
  account_read_only: 402,
  feature_not_in_plan: 402,
  no_free_seat: 402,
  billing_refused: 409,
  subscription_active: 409,
  service_down: 503,
  internal_error: 500,
};

/** An error the user can understand. The web app translates the code. */
export class AppError extends Error {
  readonly status: number;

  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly fields?: { path: string; message: string }[],
  ) {
    super(message);
    this.name = 'AppError';
    this.status = STATUS[code];
  }
}

export const notFound = () => new AppError('not_found', 'Not found');
