import { z } from 'zod';
import { companyAccountSchema } from './billing.ts';
import { DOCUMENT_TYPES, GSTIN_SERIES, SERIES_PREFIX_PATTERN, seriesFits } from './numbering.ts';
import { PERMISSIONS, ROLE_CODES } from './permissions.ts';

/** Request and response shapes shared by the API, its OpenAPI file and the web app. */

export const LOCALES = ['en', 'hi'] as const;
export const localeSchema = z.enum(LOCALES);
export type Locale = z.infer<typeof localeSchema>;

/** Every error code has a message in both languages in the web app. */
export const ERROR_CODES = [
  'validation_failed',
  'not_signed_in',
  'forbidden',
  'not_found',
  'csrf_failed',
  'idempotency_key_required',
  'idempotency_key_reused',
  'rate_limited',
  'conflict',
  'stale_version',
  'last_owner',
  'already_member',
  'already_invited',
  'sign_up_closed',
  'invitation_invalid',
  'invitation_wrong_email',
  'sign_in_failed',
  'link_invalid',
  'password_weak',
  'password_leaked',
  'password_wrong',
  'code_required',
  'code_wrong',
  'support_read_only',
  'series_prefix_taken',
  'series_in_use',
  'series_needs_default',
  'number_date_order',
  'number_too_long',
  'name_taken',
  'sku_taken',
  'barcode_taken',
  'needs_default',
  'file_too_big',
  'file_not_document',
  'too_many_files',
  'file_not_excel',
  'file_not_photo',
  'bill_reader_off',
  'photo_limit',
  'file_empty',
  'file_too_long',
  'import_closed',
  'import_has_errors',
  'period_closed',
  'date_in_future',
  'before_books',
  'period_order',
  'has_problems',
  'already_reversed',
  'already_settled',
  'settles_too_much',
  'statement_columns',
  'match_differs',
  'already_decided',
  'own_request',
  'account_in_use',
  'control_account',
  'books_started',
  'not_enough_stock',
  'not_enough_stock_then',
  'not_on_shelf',
  'shelf_off',
  'shelf_not_empty',
  'kept_for_orders',
  'held_for_check',
  'serial_wrong',
  'credit_blocked',
  'more_than_asked',
  'more_than_picked',
  'nothing_to_pick',
  'nothing_picked',
  'not_picked_yet',
  'picking_over',
  'being_picked',
  'no_code',
  'production_off',
  'production_open',
  'production_stage',
  'production_no_materials',
  'payroll_off',
  'payroll_open',
  'payroll_rules_missing',
  'payroll_fixed',
  'pay_run_there',
  'pay_run_stage',
  'pay_run_problems',
  'pay_run_empty',
  'no_approver',
  'salary_paid',
  'advance_used',
  'code_taken',
  'not_leaving',
  'attendance_sheet',
  'office_number_missing',
  'job_work_unconfirmed',
  'job_worker_state',
  'not_sent_out',
  'byproducts_too_high',
  'more_than_used',
  'item_in_use',
  'warehouse_in_use',
  'registration_in_use',
  'gstin_taken',
  'gstin_other_pan',
  'needs_regular',
  'different_gstins',
  'branch_transfer_unconfirmed',
  'transfer_month_over',
  'quantity_left',
  'free_goods_unconfirmed',
  'buyer_address_missing',
  'hsn_too_short',
  'shop_closed',
  'too_many_waiting',
  'no_address',
  'nothing_overdue',
  'reminder_limit',
  'cheque_used',
  'reminded_today',
  'quote_expired',
  'sent_today',
  'no_supplier_email',
  'has_later_documents',
  'duplicate_bill',
  'duplicate_credit',
  'invoice_is_here',
  'invoice_not_found',
  'self_invoice_unconfirmed',
  'self_invoice_not_needed',
  'nothing_to_post',
  'total_differs',
  'gst_rules_missing',
  'gst_rate_missing',
  'company_incomplete',
  'scheme_not_supported',
  'use_credit_note',
  'export_running',
  'export_gone',
  'statement_too_long',
  'e_document_active',
  'too_late_for_gst',
  'account_read_only',
  'feature_not_in_plan',
  'no_free_seat',
  'billing_refused',
  'subscription_active',
  'service_down',
  'internal_error',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const errorResponseSchema = z.object({
  error: z.object({
    code: z.enum(ERROR_CODES),
    message: z.string(),
    requestId: z.string(),
    fields: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
  }),
});

const id = z.uuid();
const timestamp = z.iso.datetime();
const roleCode = z.enum(ROLE_CODES);

export const companySummarySchema = z.object({ id, name: z.string() });

export const sessionSchema = z.object({
  user: z.object({
    id,
    name: z.string(),
    email: z.string(),
    locale: localeSchema,
  }),
  csrfToken: z.string(),
  companies: z.array(companySummarySchema),
  /** False when the notice changed since this person agreed. */
  privacyAccepted: z.boolean(),
  /** Set when a support employee is looking, with the owner's permission. */
  support: z.object({ until: timestamp }).nullable(),
});
export type Session = z.infer<typeof sessionSchema>;

/** Six digits from an authenticator app, or a recovery code. */
const codeSchema = z.string().trim().min(6).max(20);
export const updateProfileSchema = z
  .strictObject({ locale: localeSchema, name: z.string().trim().min(2).max(100) })
  .partial();

/** Change this when the privacy notice changes in a way that needs a new "yes" from everyone. */
export const PRIVACY_VERSION = '2027-01-draft';
const privacyVersion = z.literal(PRIVACY_VERSION);
export const acceptPrivacySchema = z.strictObject({ privacyVersion });
export const deleteAccountSchema = z.strictObject({ password: z.string().max(1000), code: codeSchema.optional() });
export const clientErrorSchema = z.strictObject({
  message: z.string().max(500),
  stack: z.string().max(4000),
  path: z.string().max(300),
});

export const companyNameSchema = z.string().trim().min(2).max(200);
export const createCompanySchema = z.strictObject({ name: companyNameSchema });
/** Extra parts. Until one is switched on, nobody sees its pages. */
export const COMPANY_PARTS = ['production', 'payroll'] as const;
export type CompanyPart = (typeof COMPANY_PARTS)[number];

export const companySchema = companySummarySchema.extend({
  rowVersion: z.number().int(),
  permissions: z.array(z.enum(PERMISSIONS)),
  account: companyAccountSchema,
  /** Parts that this company has switched on. */
  parts: z.array(z.enum(COMPANY_PARTS)),
});
export type Company = z.infer<typeof companySchema>;
export const updateCompanySchema = z.strictObject({
  name: companyNameSchema,
  rowVersion: z.number().int(),
});

export const memberSchema = z.object({
  id,
  name: z.string(),
  email: z.string(),
  roles: z.array(roleCode),
  isYou: z.boolean(),
});
export type Member = z.infer<typeof memberSchema>;

const rolesSchema = z
  .array(roleCode)
  .min(1)
  .max(ROLE_CODES.length)
  .refine((roles) => new Set(roles).size === roles.length, 'Each role can be given once');
export const updateMemberSchema = z.strictObject({ roles: rolesSchema });

export const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());

export const MIN_PASSWORD_LENGTH = 12;
export const passwordSchema = z.string().min(MIN_PASSWORD_LENGTH).max(128);
/** A path on our own site, so a link cannot send people elsewhere after sign-in. */
export const returnPathSchema = z
  .string()
  .max(300)
  .regex(/^\/(?![/\\])[\w/?=&.-]*$/);
export const signInSchema = z.strictObject({ email: emailSchema, password: z.string().max(1000), code: codeSchema.optional() });
export const signUpSchema = z.strictObject({
  email: emailSchema,
  name: z.string().trim().min(2).max(100),
  locale: localeSchema,
  returnTo: returnPathSchema,
  /** The person ticked the box under this version of the privacy notice. */
  privacyVersion,
  /** From the link in an invitation. Needed where only invited people may open an account. */
  invitation: z.string().max(200).optional(),
});
export const forgotPasswordSchema = z.strictObject({
  email: emailSchema,
  locale: localeSchema,
  returnTo: returnPathSchema,
});
export const setPasswordSchema = z.strictObject({
  token: z.string().min(1).max(100),
  password: passwordSchema,
});
export const secondStepSchema = z.object({ on: z.boolean(), recoveryCodesLeft: z.number().int() });
export type SecondStep = z.infer<typeof secondStepSchema>;
export const startSecondStepSchema = z.strictObject({ password: z.string().max(1000) });
export const secondStepSetupSchema = z.object({
  /** To type in, when the picture cannot be scanned. */
  secret: z.string(),
  /** The picture, as rows of black and white squares. */
  qr: z.array(z.string()),
});
export type SecondStepSetup = z.infer<typeof secondStepSetupSchema>;
export const confirmSecondStepSchema = z.strictObject({ code: codeSchema });
export const recoveryCodesSchema = z.object({ recoveryCodes: z.array(z.string()) });
export const stopSecondStepSchema = z.strictObject({ password: z.string().max(1000), code: codeSchema });

export const SUPPORT_HOURS = [4, 24, 72] as const;
export const allowSupportSchema = z.strictObject({
  reason: z.string().trim().min(3).max(300),
  hours: z.literal(SUPPORT_HOURS),
});
export const supportAccessSchema = z.object({
  id,
  reason: z.string(),
  allowedBy: z.string().nullable(),
  createdAt: timestamp,
  expiresAt: timestamp,
  active: z.boolean(),
  visits: z.array(z.object({ staffName: z.string(), at: timestamp })),
});
export type SupportAccess = z.infer<typeof supportAccessSchema>;

export const createInvitationSchema = z.strictObject({ email: emailSchema, roles: rolesSchema });
export const invitationSchema = z.object({
  id,
  email: z.string(),
  roles: z.array(roleCode),
  expiresAt: timestamp,
  expired: z.boolean(),
});
export type Invitation = z.infer<typeof invitationSchema>;
export const acceptInvitationSchema = z.strictObject({ token: z.string().min(1).max(300) });

export const numberSeriesSchema = z.object({
  id,
  documentType: z.enum(DOCUMENT_TYPES),
  prefix: z.string(),
  padWidth: z.number().int(),
  isDefault: z.boolean(),
  isActive: z.boolean(),
  /** Only for documents of this GSTIN. Empty: for all others. */
  gstRegistrationId: id.nullable(),
  inUse: z.boolean(),
  nextNumber: z.string(),
  rowVersion: z.number().int(),
});
export type NumberSeries = z.infer<typeof numberSeriesSchema>;

const prefix = z.string().trim().toUpperCase().min(1).max(8).regex(SERIES_PREFIX_PATTERN);
const padWidth = z.number().int().min(1).max(8);
const fits = {
  check: seriesFits,
  options: { path: ['prefix'], message: 'Document numbers can have at most 16 characters' },
};
export const createNumberSeriesSchema = z
  .strictObject({ documentType: z.enum(DOCUMENT_TYPES), prefix, padWidth, isDefault: z.boolean(), gstRegistrationId: id.nullable().default(null) })
  .refine((s) => s.gstRegistrationId === null || s.documentType in GSTIN_SERIES, { path: ['gstRegistrationId'] })
  .refine(fits.check, fits.options);
export const updateNumberSeriesSchema = z
  .strictObject({
    prefix,
    padWidth,
    isDefault: z.boolean(),
    isActive: z.boolean(),
    rowVersion: z.number().int(),
  })
  .refine(fits.check, fits.options);

export const AUDITED_TABLES = [
  'tenant',
  'role',
  'membership',
  'membership_role',
  'invitation',
  'number_series',
  'company_profile',
  'gst_registration',
  'export_job',
  'subscription',
  'support_access',
  'support_visit',
  'warehouse',
  'unit',
  'item_group',
  'item',
  'item_pack',
  'price_list',
  'scheme',
  'route',
  'salesperson',
  'order_link',
  'price_list_line',
  'party',
  'party_address',
  'import_job',
  'approval_limit',
  'approval_request',
  'account',
  'account_role',
  'accounting_setting',
  'accounting_period',
  'journal',
  'money_voucher',
  'post_dated_cheque',
  'party_bank',
  'bank_statement',
  'bank_match',
  'inventory_setting',
  'batch',
  'stock_transfer',
  'stock_count',
  'stock_adjustment',
  'reorder_rule',
  'shelf',
  'warehouse_level',
  'pick_list',
  'production_setting',
  'recipe',
  'recipe_version',
  'production_order',
  'production_entry',
  'job_work_challan',
  'job_work_return',
  'payroll_setting',
  'employee',
  'salary_structure',
  'attendance',
  'leave_entry',
  'staff_advance',
  'staff_payment',
  'pay_run',
  'payroll_extra',
  'purchase_requisition',
  'rfq',
  'rfq_supplier',
  'supplier_quote',
  'purchase_order',
  'goods_receipt',
  'supplier_bill',
  'purchase_return',
  'supplier_credit',
  'freight_charge',
  'self_invoice',
  'item_tax_rate',
  'sales_setting',
  'reminder_setting',
  'sales_order',
  'delivery',
  'sales_invoice',
  'sales_note',
  'share_link',
  'input_document',
  'gst_setoff',
  'tax_payment',
  'e_document',
] as const;
export const auditQuerySchema = z.object({
  table: z.enum(AUDITED_TABLES).optional(),
  before: z.string().regex(/^\d{1,18}$/).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const auditEventSchema = z.object({
  seq: z.string(),
  occurredAt: timestamp,
  /** `null` when the system made the change during an update. */
  actorName: z.string().nullable(),
  requestId: z.string().nullable(),
  table: z.enum(AUDITED_TABLES),
  /** What the change was about, in words: a person, role, email address or prefix. */
  subject: z.object({ name: z.string().nullable(), role: roleCode.nullable() }),
  action: z.enum(['insert', 'update', 'delete']),
  before: z.record(z.string(), z.unknown()).nullable(),
  after: z.record(z.string(), z.unknown()).nullable(),
});
export type AuditEvent = z.infer<typeof auditEventSchema>;
export const auditPageSchema = z.object({
  items: z.array(auditEventSchema),
  nextBefore: z.string().nullable(),
});
