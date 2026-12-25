import {
  advanceInputSchema, advanceReturnSchema, attendanceQuerySchema, attendanceSchema, attendanceUploadResultSchema, attendanceUploadSchema, cancelSchema, changePayrollSettingSchema,
  createdSchema, createEmployeeSchema, createPayRunSchema, decidePayRunSchema, employeeListSchema, employeeQuerySchema, employeeSchema, leaveInputSchema, leavingSchema,
  MAX_IMPORT_BYTES, payCommissionSchema, payExtrasSchema, payMonthQuerySchema, payMonthSchema, payOfficeSchema, payrollChoicesSchema, payrollDuesSchema, payrollSettingSchema,
  payRunPageSchema, payRunQuerySchema, payRunSchema, paySalariesSchema, payslipPrintSchema, positiveMoneySchema, salaryInputSchema, saveAttendanceSchema, sendPayRunSchema,
  staffPaymentPageSchema, updateEmployeeSchema,
} from '@erp/shared';
import { z } from 'zod';
import { companyRoute, downloadSchema, type RouteInfo } from '../../kernel/http.ts';
import { loadPermissions } from '../identity/index.ts';
import { XLSX } from '../masters/index.ts';
import { attendanceSheet, getAttendance, saveAttendance, uploadAttendance } from './attendance.ts';
import { addLeave, addSalary, createEmployee, getEmployee, leavingOf, listEmployees, removeSalary, updateEmployee } from './employees.ts';
import { bankFile, esiFile, pfFile } from './files.ts';
import { cancelStaffPayment, changeAdvance, giveAdvance, listStaffPayments, payOffice, payrollDues, paySalaries, returnAdvance } from './payments.ts';
import { printedPayslips } from './payslip-print.ts';
import { addCommission, cancelPayRun, createPayRun, decidePayRun, getPayRun, listPayRuns, sendPayRun, setExtras } from './runs.ts';
import { changePayrollSetting, payrollChoices, payrollSetting } from './settings.ts';

const C = '/companies/{companyId}';
const done = z.object({ ok: z.literal(true) });
const OK = { ok: true } as const;
const createdId = z.object({ id: z.uuid() });
const employeeId = z.object({ employeeId: z.uuid() });
const advanceId = z.object({ advanceId: z.uuid() });
const payRunId = z.object({ payRunId: z.uuid() });
const VIEW = 'payroll.view';
const MANAGE = 'payroll.manage';
const XLSX_DOWNLOAD = { contentType: XLSX };

export const payrollRoutes: RouteInfo[] = [
  companyRoute(loadPermissions, {
    method: 'get', path: `${C}/payroll-settings`, summary: 'Whether the company pays salaries here, and how', permission: ['payroll.view', 'company.manage'],
    response: payrollSettingSchema, handler: (ctx) => payrollSetting(ctx),
  }),
  companyRoute(loadPermissions, {
    // Without `feature`: switching off always works. The handler asks when it is switched on.
    method: 'put', path: `${C}/payroll-settings`, summary: 'Switch salaries on or off, and PF, ESI and professional tax', permission: MANAGE,
    body: changePayrollSettingSchema, response: payrollSettingSchema, handler: ({ body, ...ctx }) => changePayrollSetting(ctx, body),
  }),
  companyRoute(loadPermissions, {
    method: 'get', path: `${C}/payroll-choices`, summary: 'Warehouses, salespeople and money accounts for the forms', permission: MANAGE,
    response: payrollChoicesSchema, handler: (ctx) => payrollChoices(ctx),
  }),

  companyRoute(loadPermissions, {
    method: 'get', path: `${C}/employees`, summary: 'Employees', permission: VIEW, query: employeeQuerySchema, response: employeeListSchema,
    handler: ({ query, ...ctx }) => listEmployees(ctx, query),
  }),
  companyRoute(loadPermissions, {
    method: 'post', path: `${C}/employees`, summary: 'Add an employee', permission: MANAGE, feature: 'payroll', body: createEmployeeSchema, status: 201, response: createdId,
    handler: ({ body, ...ctx }) => createEmployee(ctx, body),
  }),
  companyRoute(loadPermissions, {
    method: 'get', path: `${C}/employees/{employeeId}`, summary: 'One employee, with salaries, leave, advances and payslips', permission: VIEW, params: employeeId,
    response: employeeSchema, handler: ({ params, ...ctx }) => getEmployee(ctx, params.employeeId),
  }),
  companyRoute(loadPermissions, {
    method: 'put', path: `${C}/employees/{employeeId}`, summary: 'Change an employee, or enter their last day', permission: MANAGE, params: employeeId, body: updateEmployeeSchema,
    response: done, handler: async ({ params, body, ...ctx }) => { await updateEmployee(ctx, params.employeeId, body); return OK; },
  }),
  companyRoute(loadPermissions, {
    method: 'post', path: `${C}/employees/{employeeId}/salaries`, summary: 'A salary from a month on. A raise is a new one', permission: MANAGE, feature: 'payroll',
    params: employeeId, body: salaryInputSchema, status: 201, response: createdId, handler: ({ params, body, ...ctx }) => addSalary(ctx, params.employeeId, body),
  }),
  companyRoute(loadPermissions, {
    method: 'delete', path: `${C}/employees/{employeeId}/salaries/{salaryId}`, summary: 'Take away a salary that nobody was paid with', permission: MANAGE,
    params: employeeId.extend({ salaryId: z.uuid() }), response: done,
    handler: async ({ params, ...ctx }) => { await removeSalary(ctx, params.employeeId, params.salaryId); return OK; },
  }),
  companyRoute(loadPermissions, {
    method: 'post', path: `${C}/employees/{employeeId}/leave`, summary: 'Give paid leave, or correct what is left', permission: MANAGE, feature: 'payroll', params: employeeId,
    body: leaveInputSchema, status: 201, response: createdId, handler: ({ params, body, ...ctx }) => addLeave(ctx, params.employeeId, body),
  }),
  companyRoute(loadPermissions, {
    method: 'get', path: `${C}/employees/{employeeId}/leaving`, summary: 'What someone who leaves may be owed', permission: VIEW, params: employeeId, response: leavingSchema,
    handler: ({ params, ...ctx }) => leavingOf(ctx, params.employeeId),
  }),
  companyRoute(loadPermissions, {
    method: 'post', path: `${C}/employees/{employeeId}/advances`, summary: 'Give an advance', permission: MANAGE, feature: 'payroll', params: employeeId, body: advanceInputSchema,
    status: 201, response: createdSchema, handler: ({ params, body, ...ctx }) => giveAdvance(ctx, params.employeeId, body),
  }),
  companyRoute(loadPermissions, {
    method: 'put', path: `${C}/staff-advances/{advanceId}`, summary: 'Change how an advance is taken back', permission: MANAGE, params: advanceId,
    body: z.strictObject({ instalment: positiveMoneySchema, firstMonth: payMonthSchema }), response: done,
    handler: async ({ params, body, ...ctx }) => { await changeAdvance(ctx, params.advanceId, body); return OK; },
  }),
  companyRoute(loadPermissions, {
    method: 'post', path: `${C}/staff-advances/{advanceId}/return`, summary: 'Money that came back from an advance', permission: MANAGE, params: advanceId,
    body: advanceReturnSchema, status: 201, response: createdSchema, handler: ({ params, body, ...ctx }) => returnAdvance(ctx, params.advanceId, body),
  }),

  companyRoute(loadPermissions, {
    method: 'get', path: `${C}/attendance`, summary: 'Attendance of a month', permission: VIEW, query: attendanceQuerySchema, response: attendanceSchema,
    handler: ({ query, ...ctx }) => getAttendance(ctx, query.month),
  }),
  companyRoute(loadPermissions, {
    method: 'put', path: `${C}/attendance`, summary: 'Mark attendance', permission: MANAGE, feature: 'payroll', body: saveAttendanceSchema, response: done,
    handler: async ({ body, ...ctx }) => { await saveAttendance(ctx, body.month, body.rows); return OK; },
  }),
  companyRoute(loadPermissions, {
    method: 'get', path: `${C}/attendance/sheet`, summary: 'An Excel sheet of the month to fill in', permission: VIEW, query: attendanceQuerySchema, download: XLSX_DOWNLOAD,
    response: downloadSchema, handler: ({ query, ...ctx }) => attendanceSheet(ctx, query.month),
  }),
  companyRoute(loadPermissions, {
    method: 'post', path: `${C}/attendance/upload`, summary: 'Take over a filled-in sheet, all of it or nothing', permission: MANAGE, feature: 'payroll', query: attendanceUploadSchema,
    upload: { contentType: XLSX, maxBytes: MAX_IMPORT_BYTES }, response: attendanceUploadResultSchema, handler: ({ query, file, ...ctx }) => uploadAttendance(ctx, query.month, file),
  }),

  companyRoute(loadPermissions, {
    method: 'get', path: `${C}/pay-runs`, summary: 'Pay runs', permission: VIEW, query: payRunQuerySchema, response: payRunPageSchema,
    handler: ({ query, ...ctx }) => listPayRuns(ctx, query.after),
  }),
  companyRoute(loadPermissions, {
    method: 'post', path: `${C}/pay-runs`, summary: 'Start the pay run of a month, or the last salary of one person', permission: MANAGE, feature: 'payroll', body: createPayRunSchema,
    status: 201, response: createdId, handler: ({ body, ...ctx }) => createPayRun(ctx, body),
  }),
  companyRoute(loadPermissions, {
    method: 'get', path: `${C}/pay-runs/{payRunId}`, summary: 'One pay run. A draft is worked out again each time', permission: VIEW, params: payRunId, response: payRunSchema,
    handler: ({ params, ...ctx }) => getPayRun(ctx, params.payRunId),
  }),
  companyRoute(loadPermissions, {
    method: 'put', path: `${C}/pay-runs/{payRunId}/extras`, summary: 'What one person gets or has taken off in this month only', permission: MANAGE, params: payRunId, body: payExtrasSchema,
    response: done, handler: async ({ params, body, ...ctx }) => { await setExtras(ctx, params.payRunId, body); return OK; },
  }),
  companyRoute(loadPermissions, {
    method: 'post', path: `${C}/pay-runs/{payRunId}/commission`, summary: 'Bring in the commission of salespeople', permission: MANAGE, params: payRunId, body: payCommissionSchema,
    response: z.object({ people: z.number().int() }), handler: ({ params, body, ...ctx }) => addCommission(ctx, params.payRunId, body),
  }),
  companyRoute(loadPermissions, {
    method: 'post', path: `${C}/pay-runs/{payRunId}/send`, summary: 'Fix the numbers and send them for approval', permission: MANAGE, params: payRunId, body: sendPayRunSchema, response: done,
    handler: async ({ params, body, ...ctx }) => { await sendPayRun(ctx, params.payRunId, body); return OK; },
  }),
  companyRoute(loadPermissions, {
    method: 'post', path: `${C}/pay-runs/{payRunId}/decision`, summary: 'Approve, send back or withdraw. Whoever sent it cannot approve', permission: ['payroll.approve', MANAGE],
    params: payRunId, body: decidePayRunSchema, response: done, handler: async ({ params, body, ...ctx }) => { await decidePayRun(ctx, params.payRunId, body); return OK; },
  }),
  companyRoute(loadPermissions, {
    method: 'post', path: `${C}/pay-runs/{payRunId}/cancel`, summary: 'Cancel a draft, or a posted run that nobody was paid from', permission: ['payroll.approve', MANAGE], params: payRunId,
    body: cancelSchema, response: done, handler: async ({ params, body, ...ctx }) => { await cancelPayRun(ctx, params.payRunId, body); return OK; },
  }),
  companyRoute(loadPermissions, {
    method: 'post', path: `${C}/pay-runs/{payRunId}/payments`, summary: 'Record that salaries were paid', permission: MANAGE, params: payRunId, body: paySalariesSchema, status: 201,
    response: createdSchema, handler: ({ params, body, ...ctx }) => paySalaries(ctx, params.payRunId, body),
  }),
  companyRoute(loadPermissions, {
    method: 'get', path: `${C}/pay-runs/{payRunId}/bank-file`, summary: 'The bank payments that are left, as an Excel file', permission: MANAGE, params: payRunId, download: XLSX_DOWNLOAD,
    response: downloadSchema, handler: ({ params, ...ctx }) => bankFile(ctx, params.payRunId),
  }),
  companyRoute(loadPermissions, {
    method: 'get', path: `${C}/pay-runs/{payRunId}/payslips`, summary: 'Payslips as a PDF, for everybody or one person', permission: VIEW, params: payRunId, query: payslipPrintSchema,
    download: { contentType: 'application/pdf' }, response: downloadSchema, handler: ({ params, query, ...ctx }) => printedPayslips(ctx, params.payRunId, query),
  }),

  companyRoute(loadPermissions, {
    method: 'get', path: `${C}/payroll-dues`, summary: 'What is owed to the PF, ESI and tax offices', permission: VIEW, response: payrollDuesSchema, handler: (ctx) => payrollDues(ctx),
  }),
  companyRoute(loadPermissions, {
    method: 'get', path: `${C}/payroll-dues/pf-file`, summary: 'The PF return of a month as a text file', permission: MANAGE, query: payMonthQuerySchema, download: { contentType: 'text/plain' },
    response: downloadSchema, handler: ({ query, ...ctx }) => pfFile(ctx, query.month),
  }),
  companyRoute(loadPermissions, {
    method: 'get', path: `${C}/payroll-dues/esi-file`, summary: 'The ESI contribution of a month as an Excel file', permission: MANAGE, query: payMonthQuerySchema, download: XLSX_DOWNLOAD,
    response: downloadSchema, handler: ({ query, ...ctx }) => esiFile(ctx, query.month),
  }),
  companyRoute(loadPermissions, {
    method: 'get', path: `${C}/staff-payments`, summary: 'Salaries, advances and dues that were paid', permission: VIEW, query: payRunQuerySchema, response: staffPaymentPageSchema,
    handler: ({ query, ...ctx }) => listStaffPayments(ctx, query.after),
  }),
  companyRoute(loadPermissions, {
    method: 'post', path: `${C}/staff-payments`, summary: 'Record a payment to the PF, ESI or a tax office', permission: MANAGE, body: payOfficeSchema, status: 201, response: createdSchema,
    handler: ({ body, ...ctx }) => payOffice(ctx, body),
  }),
  companyRoute(loadPermissions, {
    method: 'post', path: `${C}/staff-payments/{staffPaymentId}/cancel`, summary: 'Cancel a payment that was entered wrongly', permission: MANAGE,
    params: z.object({ staffPaymentId: z.uuid() }), body: cancelSchema, response: done,
    handler: async ({ params, body, ...ctx }) => { await cancelStaffPayment(ctx, params.staffPaymentId, body); return OK; },
  }),
];
