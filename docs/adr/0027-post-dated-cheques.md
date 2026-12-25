# 0027. Post-dated cheques

**Status:** Accepted

A cheque with a later date is a promise. The customer still owes the money, and nothing is in our bank.

- **Nothing is posted** when cheques are entered. They stand in a register (`post_dated_cheque`), one row for each cheque.
  Many programs post them to a "cheques in hand" account at once; then dues look paid that are not. For the same reason they do
  not free up credit: the invoice form shows them beside the credit left.
- **Using one** opens the usual receipt or payment. It must be exactly the cheque: the same party, amount and account, by
  cheque, and not before its date. One cheque makes one voucher; two people pressing at once get one receipt. A payment above the
  limit waits for approval, and the cheque is used when it is approved.
- **Bounced** is not a button: the receipt or payment is cancelled as always, which puts the dues back, and the cheque is open
  again. It can be deposited once more or given back. Bank charges are entered as a payment.
- **Three months** after its date a bank no longer pays a cheque
  ([RBI, 4 Nov 2011](https://www.rbi.org.in/Scripts/NotificationUser.aspx?Id=6805&Mode=0)). It is then marked, and can only be given back.
- What was entered cannot be changed. A wrong one is given back with a reason and entered again.

## Limits

- The dues list and the payment reminders do not know about cheques in hand.
- No list of cheques to print for the bank (deposit slip), and no printing of cheques.
- Notice periods after a cheque bounces (Negotiable Instruments Act, s.138) are not followed. Ask a lawyer.
