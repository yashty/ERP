/** Must be imported before anything of the app, which reads these when it starts. */
const OWNER = process.env.LOAD_OWNER_DATABASE_URL ?? 'postgresql://erp_owner:dev-only-owner@localhost:5432/erp_load';
if (!new URL(OWNER).pathname.endsWith('_load')) throw new Error('The database for the load test must have a name that ends in _load');
export const OWNER_URL = OWNER;

const app = new URL(OWNER);
app.username = 'erp_app';
app.password = process.env.LOAD_APP_PASSWORD ?? 'dev-only-app';
/** The programs under test get the same settings, so that sessions made here work there. */
export const ENV = {
  DATABASE_URL: app.href,
  REDIS_URL: process.env.LOAD_REDIS_URL ?? 'redis://localhost:6379/7',
  PORT: '4300',
  LOG_LEVEL: 'warn',
  // With payment switched on, because that is what customers will have.
  BILLING_PROVIDER: 'razorpay',
  RAZORPAY_KEY_ID: 'load',
  RAZORPAY_KEY_SECRET: 'load',
  RAZORPAY_WEBHOOK_SECRET: 'load',
};
Object.assign(process.env, ENV);

/** Companies, and how much the busiest one has compared with the others. */
export const COMPANIES = 100;
export const COPIES = 8;
export const COPIES_BIG = 60;
