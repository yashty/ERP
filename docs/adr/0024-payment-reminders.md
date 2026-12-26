# 0024. Payment reminders

**Status:** Accepted

- **Off at first.** A company switches reminders on and says when: after how many days, how often again, and from what
  amount. A customer can be left out. A person can also remind one customer by hand, once a day in each way.
- **One message for all bills** of a customer that are late, less what they paid in advance. If the advance covers it,
  nothing is sent.
- Every morning the program looks at how things **stand**, not at what changed. So a morning that was missed is made up
  on the next one. Messages start between 10 and 17 o'clock in India.
- **Just before sending, the debt is looked up again.** Paid meanwhile, or the day is over: not sent.
- The database allows one message for each customer, way and day, however often the job runs. There is one gap: if the
  program stops in the second between sending and noting it, the message goes out again. Neither email nor WhatsApp
  offers a way to prevent that, and twice is better than never.
- **Email** goes from our address, with the company's as the address for replies.
- **WhatsApp** goes through Meta's Cloud API from one number of ours, with a text that Meta approved. Without the
  settings the choice is not offered, and nothing pretends to be sent. Meta reports what became of each message. The
  reports are signed, and carry our own reference, which says whose message it was.
- We pay for WhatsApp, so each company has a limit for the month (`WHATSAPP_MONTHLY_LIMIT`). Email has 500 a day for each
  company, so a company made for spam cannot do much harm.
- **SMS is left out:** in India each sender and text must first be registered with the telephone companies.

## Not checked

Meta's own pages could not be opened from where this was built. The fields come from two published client libraries,
`whatsapp-api-js` 6.4 and `@great-detail/whatsapp` 9.2, which agree. No real message was ever sent. Try it on staging
first.

## Later

A number for each company, reminders before the due date, and a link to pay.
