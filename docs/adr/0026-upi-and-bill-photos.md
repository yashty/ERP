# 0026. Paying by UPI, and supplier bills from a photo

**Status:** Accepted

## UPI code on invoices

A company enters its UPI ID under Sales settings. Every printed or shared invoice that is not fully paid then carries a QR
code for exactly what is still owed, with the invoice number as the note.

- It is a plain `upi://pay` link (`pa`, `pn`, `am`, `cu`, `tn`) without a payment company in between, so there are no fees to
  us. Therefore **nobody tells the program that the money came**: a person enters the receipt, or matches the bank statement.
- The amount is that of the moment of printing. An old copy still shows the old amount.
- Not a certified merchant code (`mc`, `tr`, signature), which only a bank or payment company can give. Banks and apps set
  their own limits for payments to such codes. The link follows public copies of NPCI's linking specification and Google
  Pay's page; **no real payment was tried**. Try a small one before going live.

## Supplier bills from a photo

The photo goes to Anthropic's API, which returns the printed text in a fixed form. A person checks it beside the photo and
saves the bill through the usual form.

- **It only drafts.** Nothing is posted, and no GST is decided: amounts are copied as printed. The usual checks still decide,
  such as "the lines, charges and GST must give the total" and "this bill number was entered already", and so do approvals.
- **Off until the owner agrees**, for each company, under Settings, Company, where it says who gets what. Checked again just
  before a photo is sent. Without `BILL_READER` on the server it cannot be switched on.
- **What comes back is not trusted**: a bill is text by a stranger. Every value passes our own checks or stays empty, and it can
  only fill fields that a person then sees. It never picks a supplier or item by itself:
  - supplier: by GSTIN, else exactly the same name;
  - item: what a person chose for this supplier's name before (`supplier_item_name`), else exactly the same name or code;
  - unit: one that the item has. Otherwise quantity and price stay empty, so that a wrong count cannot slip into stock.
- **Goods already received** are found and put on the receipt's line, so that they do not come into stock twice.
- **Cost.** We pay for each photo, so each company has a limit for the month (`BILL_READER_MONTHLY_LIMIT`). The tokens of each
  reading are in `bill_photo`. The model is a setting without a default.
- **Failures.** Busy or down: tried again by the job queue. Refused, unreadable, not a bill or over 3 minutes: the person is told, and
  types the bill. It is not sent to a second model.
- **Kept** until the bill is saved, or for 30 days. The browser makes the picture smaller first, which also removes the place
  where it was taken.
- Plain HTTPS as for WhatsApp, without the vendor's library: one request, and no new dependency.

## Limits

- **Not tried with the real service**, only with a stand-in (`apps/api/test/fake-bill-reader.ts`). How well it reads real bills,
  handwriting and Hindi, and what one costs, must be measured with real bills first.
- One photo for a bill. No PDF, and no bills of several pages.
- New suppliers and items are not made from the photo. Expenses and TDS are not filled in.
- A job holds one of the worker's five places and a database connection while it waits for the answer.
- What the service keeps, and for how long, is set by the contract with it. A lawyer must look at it, see
  [privacy](../privacy.md).
