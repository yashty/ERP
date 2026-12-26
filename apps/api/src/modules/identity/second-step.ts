import { type Locale } from '@erp/shared';
import qrcode from 'qrcode-generator';
import { decryptField, encryptField } from '../../kernel/crypto.ts';
import { type Actor, type Tx, withUser } from '../../kernel/db.ts';
import { AppError } from '../../kernel/errors.ts';
import { sendMail } from '../../kernel/mail.ts';
import { checkPassword } from '../../kernel/password.ts';
import { limitRate } from '../../kernel/rate-limit.ts';
import { checkCode, hashRecoveryCode, newRecoveryCodes, newSecret, setupLink } from '../../kernel/totp.ts';

/** Two-step login: after the password, a code from an app on the person's phone. */
export async function secondStepStatus(actor: Actor) {
  const row = await withUser(actor, (tx) => tx.userSecondStep.findUnique({ where: { userId: actor.userId } }));
  const on = row?.confirmedAt != null;
  return { on, recoveryCodesLeft: on ? row.recoveryHashes.length : 0 };
}

/** The password again, so that an unlocked computer is not enough to change how someone signs in. */
export async function confirmPassword(tx: Tx, actor: Actor, password: string): Promise<void> {
  await limitRate(`password:${actor.userId}`, 10, 15 * 60);
  const credential = await tx.userCredential.findUnique({ where: { userId: actor.userId } });
  if (!(await checkPassword(password, credential?.passwordHash))) throw new AppError('password_wrong', 'The password is not right');
}

export function startSecondStep(actor: Actor, password: string) {
  return withUser(actor, async (tx) => {
    await confirmPassword(tx, actor, password);
    const user = await tx.appUser.findUniqueOrThrow({ where: { id: actor.userId } });
    const old = await tx.userSecondStep.findUnique({ where: { userId: user.id } });
    if (old?.confirmedAt) throw new AppError('conflict', 'Two-step login is on already');
    const secret = newSecret();
    const stored = { secret: encryptField(secret, user.id), lastStep: 0 };
    await tx.userSecondStep.upsert({ where: { userId: user.id }, create: { userId: user.id, ...stored }, update: stored });
    const code = qrcode(0, 'M');
    code.addData(setupLink(secret, user.email, 'ERP'));
    code.make();
    const size = Array.from({ length: code.getModuleCount() }, (_, i) => i);
    return { secret, qr: size.map((row) => size.map((column) => (code.isDark(row, column) ? '1' : '0')).join('')) };
  });
}

export async function confirmSecondStep(actor: Actor, code: string) {
  await limitRate(`code:${actor.userId}`, 10, 15 * 60);
  const recoveryCodes = newRecoveryCodes();
  const user = await withUser(actor, async (tx) => {
    const row = await lock(tx, actor.userId);
    if (!row || row.confirmedAt) throw new AppError('conflict', 'Start again');
    const step = checkCode(decryptField(row.secret, actor.userId), code, Number(row.lastStep));
    if (step === null) throw new AppError('code_wrong', 'This code is not right');
    await tx.userSecondStep.update({
      where: { userId: actor.userId },
      data: { confirmedAt: new Date(), lastStep: step, recoveryHashes: recoveryCodes.map(hashRecoveryCode) },
    });
    return tx.appUser.findUniqueOrThrow({ where: { id: actor.userId } });
  });
  await sendMail({ to: user.email, ...MAIL[user.locale as Locale].on });
  return { recoveryCodes };
}

export async function stopSecondStep(actor: Actor, input: { password: string; code: string }): Promise<void> {
  const user = await withUser(actor, async (tx) => {
    await confirmPassword(tx, actor, input.password);
    await useCode(tx, actor.userId, input.code);
    await tx.userSecondStep.delete({ where: { userId: actor.userId } });
    return tx.appUser.findUniqueOrThrow({ where: { id: actor.userId } });
  });
  await sendMail({ to: user.email, ...MAIL[user.locale as Locale].off });
}

/** Called when signing in, after the password was right. */
export async function checkSecondStep(userId: string, code: string | undefined): Promise<void> {
  await withUser({ userId }, async (tx) => {
    const row = await tx.userSecondStep.findUnique({ where: { userId } });
    if (!row?.confirmedAt) return;
    if (!code) throw new AppError('code_required', 'Enter the code from your phone');
    await limitRate(`code:${userId}`, 10, 15 * 60);
    await useCode(tx, userId, code);
  });
}
export const hasSecondStep = async (userId: string) => (await secondStepStatus({ userId })).on;

async function useCode(tx: Tx, userId: string, code: string): Promise<void> {
  const row = await lock(tx, userId);
  if (!row?.confirmedAt) throw new AppError('conflict', 'Two-step login is off');
  const step = checkCode(decryptField(row.secret, userId), code, Number(row.lastStep));
  if (step !== null) {
    await tx.userSecondStep.update({ where: { userId }, data: { lastStep: step } });
    return;
  }
  const hash = hashRecoveryCode(code);
  if (!row.recoveryHashes.includes(hash)) throw new AppError('code_wrong', 'This code is not right');
  await tx.userSecondStep.update({ where: { userId }, data: { recoveryHashes: row.recoveryHashes.filter((h) => h !== hash) } });
}

/** One code cannot be used by two requests at once. */
async function lock(tx: Tx, userId: string) {
  await tx.$queryRaw`SELECT 1 FROM user_second_step WHERE user_id = ${userId}::uuid FOR UPDATE`;
  return tx.userSecondStep.findUnique({ where: { userId } });
}

const MAIL: Record<Locale, Record<'on' | 'off', { subject: string; text: string }>> = {
  en: {
    on: { subject: 'Two-step login is on', text: 'From now on, signing in to ERP needs your password and a code from your phone.\n\nIf this was not you, set a new password at once with "Forgot password".\n' },
    off: { subject: 'Two-step login is off', text: 'Signing in to ERP now needs only your password.\n\nIf this was not you, set a new password at once with "Forgot password", and turn two-step login on again.\n' },
  },
  hi: {
    on: { subject: 'दो चरण वाला साइन इन चालू है', text: 'अब ERP में साइन इन करने के लिए पासवर्ड और फ़ोन का कोड दोनों चाहिए।\n\nअगर यह आपने नहीं किया, तो "पासवर्ड भूल गए" से तुरंत नया पासवर्ड बनाएँ।\n' },
    off: { subject: 'दो चरण वाला साइन इन बंद है', text: 'अब ERP में साइन इन करने के लिए सिर्फ़ पासवर्ड चाहिए।\n\nअगर यह आपने नहीं किया, तो "पासवर्ड भूल गए" से तुरंत नया पासवर्ड बनाएँ और दो चरण वाला साइन इन फिर चालू करें।\n' },
  },
};
