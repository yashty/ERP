import { randomUUID } from 'node:crypto';
import { type Attendance, daysInMonth, nextMonth, type PayRun, todayInIndia } from '@erp/shared';
import { withTenant } from '../src/kernel/db.ts';
import { recordsThatDiffer } from '../src/modules/accounting/reports.ts';
import { addMember, Company, type Person } from './helpers.ts';

export const TODAY = todayInIndia();
export const THIS_MONTH = `${TODAY.slice(0, 8)}01`;
/** The last month that is over. */
export const MONTH = nextMonth(THIS_MONTH, -1);
export const BANK = { holderName: 'A Person', ifsc: 'HDFC0001234', accountNumber: '50100012345678' };
export const PERSON = {
  designation: null, phone: null, gender: 'male', joinedOn: '2020-01-01', weeklyOff: 0, salespersonId: null, pf: 'none', pension: true, uan: null, esi: 'none', esiNumber: null,
  professionalTax: false, payBy: 'cash', bank: null, pan: null,
};

/** A company in Maharashtra that pays salaries, with an owner who prepares and a second owner who approves. */
export class Payer {
  private constructor(
    readonly company: Company,
    readonly approver: Person,
    readonly warehouseId: string,
    readonly cash: string,
    readonly bank: string,
  ) {}
  private next = 1;

  static async create(more: object = {}): Promise<Payer> {
    const company = await Company.create();
    const approver = await addMember(company.owner, company.id, ['owner']);
    const { id: warehouseId } = await company.send<{ id: string }>('post', 'warehouses', {
      name: `Shop ${randomUUID().slice(0, 6)}`, line1: null, city: null, stateCode: '27', pincode: null, isDefault: false, isActive: true,
    });
    await company.send('put', 'payroll-settings', { on: true, pf: true, pfCode: 'MHBAN1', esi: true, esiCode: null, professionalTax: true, rowVersion: 0, ...more });
    const accounts = await company.get<{ id: string; role: string | null }[]>('accounts');
    const of = (role: string) => accounts.find((account) => account.role === role)?.id ?? '';
    return new Payer(company, approver, warehouseId, of('cash'), of('bank'));
  }

  /** Someone with a basic salary. */
  async hire(name: string, basic: string, more: object = {}): Promise<string> {
    const { id } = await this.company.send<{ id: string }>('post', 'employees', { ...PERSON, code: `E${this.next++}`, name, warehouseId: this.warehouseId, ...more });
    if (basic) await this.pay(id, basic);
    return id;
  }
  pay = (id: string, basic: string, from = '2020-01-01', more: object = {}) =>
    this.company.send('post', `employees/${id}/salaries`, { from, parts: [{ kind: 'basic', name: null, amount: basic }], ...more });

  /** Everybody present, or the marks given for one person. */
  async attend(month = MONTH, special: Record<string, string> = {}): Promise<void> {
    const { rows } = await this.company.get<Attendance>(`attendance?month=${month}`);
    const open = rows.filter((row) => !row.fixed);
    if (open.length === 0) return;
    await this.company.send('put', 'attendance', {
      month, rows: open.map((row) => ({ employeeId: row.employeeId, rowVersion: row.rowVersion, marks: special[row.employeeId] ?? 'P'.repeat(daysInMonth(month)) })),
    });
  }
  /** Closing balances by account name, without zero accounts. */
  balances = () => this.company.balances(TODAY, TODAY);
  /** How many of our records differ from the ledger. */
  differences = () =>
    withTenant(this.company.id, { userId: this.company.owner.userId }, (tx) =>
      recordsThatDiffer({ tx, tenantId: this.company.id, actor: { userId: this.company.owner.userId }, permissions: new Set() }));
  start = async (month = MONTH, more: object = { kind: 'month' }) => (await this.company.send<{ id: string }>('post', 'pay-runs', { month, ...more })).id;
  run = (id: string) => this.company.get<PayRun>(`pay-runs/${id}`);
  /** From a draft to a posted run. */
  async post(id: string, date = TODAY): Promise<PayRun> {
    await this.company.send('post', `pay-runs/${id}/send`, { date, rowVersion: (await this.run(id)).rowVersion });
    await this.company.send('post', `pay-runs/${id}/decision`, { decision: 'approve' }, this.approver);
    return this.run(id);
  }
}
export { nextMonth };
