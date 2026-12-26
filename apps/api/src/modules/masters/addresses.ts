import type { CompanyDetails, PrintAddress, StateCode } from '@erp/shared';
import { stateOfGstin } from '@erp/shared';
import type { Ctx } from '../../kernel/context.ts';
import { getCompanyDetails } from './setup.ts';

/** Names and addresses as they stand on paper. */

type Place = { line1: string | null; line2: string | null; city: string | null; pincode: string | null };
export const addressLines = (a: Place) =>
  [a.line1, a.line2, [a.city, a.pincode].filter(Boolean).join(' ')].filter((line): line is string => !!line);

export const sellerAddress = (company: CompanyDetails, name: string): PrintAddress => ({
  name: company.legalName ?? name,
  gstin: company.gstin,
  lines: addressLines(company),
  stateCode: company.stateCode,
  phone: company.phone,
});

export const buyerAddress = (
  party: { name: string; gstin: string | null; phone: string | null },
  address: (Place & { stateCode: string | null }) | undefined,
): PrintAddress => ({
  name: party.name,
  gstin: party.gstin,
  lines: address ? addressLines(address) : [],
  stateCode: (party.gstin ? stateOfGstin(party.gstin) : (address?.stateCode as StateCode | null | undefined)) ?? null,
  phone: party.phone,
});

/** Us, with one of our GSTINs. Empty: the main one. */
export async function ownAddress({ tx, tenantId }: Pick<Ctx, 'tx' | 'tenantId'>, gstRegistrationId: string | null): Promise<PrintAddress> {
  const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } });
  return sellerAddress(await getCompanyDetails(tx, tenantId, gstRegistrationId), tenant.name);
}

/** A customer or supplier at their first address. */
export async function partyAddress({ tx, tenantId }: Pick<Ctx, 'tx' | 'tenantId'>, partyId: string): Promise<PrintAddress> {
  const party = await tx.party.findUniqueOrThrow({
    where: { tenantId_id: { tenantId, id: partyId } },
    include: { addresses: { orderBy: { position: 'asc' }, take: 1 } },
  });
  return buyerAddress(party, party.addresses[0]);
}
