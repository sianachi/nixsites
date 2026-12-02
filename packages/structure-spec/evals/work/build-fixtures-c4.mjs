/* eslint-disable @typescript-eslint/explicit-module-boundary-types -- Node runs this script directly without TypeScript syntax, so return types cannot be written */
// Two fixtures for the category 4 additions (batch 5): work-trip and work-studio. Registered in build-fixtures.mjs.
// The helpers repeat the small ones of build-fixtures.mjs, which does not export them.

const slug = (label) =>
  label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'field';
const keyOf = (field) => field.key ?? slug(field.label);
const rower = (fields) => {
  const byLabel = new Map(fields.map((field) => [field.label, field]));
  return (labels) => {
    const values = {};
    for (const [label, value] of Object.entries(labels)) {
      const field = byLabel.get(label);
      if (!field) throw new Error(`No field ${label}`);
      if (value !== undefined && value !== null) values[keyOf(field)] = value;
    }
    return values;
  };
};
const text = (label) => ({ label, type: 'text' });
const num = (label) => ({ label, type: 'number' });
const date = (label) => ({ label, type: 'date' });
const check = (label) => ({ label, type: 'checkbox' });
const sel = (label, ...options) => ({ label, type: 'select', options });
const dtime = (label) => ({ label, type: 'datetime' });
/** London is on GMT in December and on BST in May. */
const at = (day, time, zone = '+00:00') => `${day}T${time}:00${zone}[Europe/London]`;

const node = (id, title, extra = {}) => ({ id, title, ...extra });
const kid = (id, title, fields, labels, extra = {}) =>
  node(id, title, { values: rower(fields)(labels), ...extra });
const note = (id, title, markdown, extra = {}) => node(id, title, { markdown, ...extra });

// ---- work-trip -------------------------------------------------------------------------------

export function trip() {
  const budget = [sel('Category', 'Ticket', 'Train', 'Hotel', 'Food'), num('Estimate')];
  const line = (id, title, category, estimate) =>
    kid(id, title, budget, { Category: category, Estimate: estimate });
  const commit = [dtime('Start'), dtime('End'), text('Location')];
  const c = (id, title, day, from, to, location) =>
    kid(id, title, commit, {
      Start: at(day, from, '+01:00'),
      End: at(day, to, '+01:00'),
      Location: location,
    });
  return {
    blueprint: {
      version: 1,
      title: 'Trip fixture',
      summary:
        'A conference trip: budget lines, a talk proposal, two commitments and the ticket confirmation.',
      root: node('tr-home', 'Design Systems Day trip', {
        markdown:
          'Conference: Design Systems Day, London, Tuesday 18 May 2027. Travel budget 450 GBP in total for ticket, train, one hotel night and food. I live in Cambridge. I want a hotel within 1 km of the venue.',
        views: [{ kind: 'list' }],
        children: [
          node('tr-budget', 'Budget', {
            fields: budget,
            views: [{ kind: 'sheet', name: 'Budget', default: true }],
            children: [
              line('tr-b-ticket', 'Conference ticket', 'Ticket', 220),
              line('tr-b-train', 'Train', 'Train', 48),
              line('tr-b-hotel', 'Hotel (one night)', 'Hotel', 140),
              line('tr-b-food', 'Food', 'Food', 30),
            ],
          }),
          note(
            'tr-talk',
            'Talk proposal',
            'Title: Tokens that survive a rebrand. 20 minutes. Submit before the call for proposals closes.',
          ),
          node('tr-commit', 'Commitments', {
            fields: commit,
            views: [
              {
                kind: 'calendar',
                name: 'Commitments',
                date: 'start',
                endDate: 'end',
                mode: 'week',
                default: true,
              },
            ],
            children: [
              c('tr-dentist', 'Dentist', '2027-05-18', '08:00', '08:45', 'Cambridge'),
              c('tr-workshop', 'Client workshop', '2027-05-17', '15:00', '17:00', 'Cambridge'),
            ],
          }),
        ],
      }),
    },
    files: [
      {
        parent: 'tr-home',
        name: 'Ticket confirmation.pdf',
        pdf: [
          'Design Systems Day 2027 ticket confirmation.',
          'Order DSD-88213.',
          'Ticket type: Early bird. Paid 175 GBP.',
          'Admits one person on 18 May 2027.',
        ],
        id: 'tr-ticket-pdf',
      },
    ],
  };
}

// ---- work-studio -----------------------------------------------------------------------------

export function studio() {
  const clients = [
    num('Day rate'),
    num('Days booked'),
    sel('Currency', 'GBP', 'EUR'),
    sel('Status', 'Active', 'Paused', 'Done'),
  ];
  const cl = (id, title, rate, days, currency, status) =>
    kid(id, title, clients, {
      'Day rate': rate,
      'Days booked': days,
      Currency: currency,
      Status: status,
    });
  const inv = [
    text('Client'),
    num('Amount'),
    sel('Currency', 'GBP', 'EUR'),
    date('Issued'),
    date('Due'),
    check('Paid'),
  ];
  const iv = (id, title, client, amount, currency, issued, due, paid) =>
    kid(id, title, inv, {
      Client: client,
      Amount: amount,
      Currency: currency,
      Issued: issued,
      Due: due,
      Paid: paid,
    });
  const cal = [dtime('Start'), dtime('End')];
  const ev = (id, title, day, from, to, prep) =>
    kid(id, title, cal, { Start: at(day, from), End: at(day, to) }, { markdown: prep });
  return {
    blueprint: {
      version: 1,
      title: 'Studio fixture',
      summary:
        'A one-person design studio: clients, invoices, tool requirements, tax notes, calendar and two contracts.',
      root: node('fr-home', 'Studio business', {
        markdown: 'Sole trader design studio. Standard day rate 400 GBP.',
        views: [{ kind: 'list' }],
        children: [
          node('fr-clients', 'Clients', {
            fields: clients,
            views: [{ kind: 'sheet', name: 'Clients', default: true }],
            children: [
              cl('fr-harbour', 'Harbour Co', 400, 12, 'GBP', 'Active'),
              cl('fr-nord', 'Nordlicht GmbH', 450, 8, 'EUR', 'Active'),
              cl('fr-quill', 'Quill', 380, 5, 'GBP', 'Done'),
              cl('fr-tallow', 'Tallow', 420, 3, 'GBP', 'Paused'),
            ],
          }),
          node('fr-invoices', 'Invoices', {
            fields: inv,
            views: [{ kind: 'sheet', name: 'Invoices', default: true }],
            children: [
              iv(
                'fr-i101',
                'INV-101',
                'Harbour Co',
                2400,
                'GBP',
                '2026-10-15',
                '2026-11-14',
                false,
              ),
              iv('fr-i102', 'INV-102', 'Quill', 1900, 'GBP', '2026-10-01', '2026-10-31', true),
              iv(
                'fr-i103',
                'INV-103',
                'Nordlicht GmbH',
                1800,
                'EUR',
                '2026-11-10',
                '2026-12-10',
                false,
              ),
              iv(
                'fr-i104',
                'INV-104',
                'Harbour Co',
                2400,
                'GBP',
                '2026-11-20',
                '2026-12-20',
                false,
              ),
              iv('fr-i105', 'INV-105', 'Tallow', 1260, 'GBP', '2026-11-25', '2026-12-25', false),
            ],
          }),
          note(
            'fr-tools',
            'Tool requirements',
            'Team of 4 seats. Budget 50 GBP per month in total. Single sign-on is required. At least 40 GB of storage per seat.',
          ),
          note(
            'fr-tax',
            'Tax notes',
            'Sales tax return for the quarter ending 31 December 2026: due 14 February 2027 (my reminder). Annual return due 31 January 2028.',
          ),
          node('fr-cal', 'Studio calendar', {
            fields: cal,
            views: [
              {
                kind: 'calendar',
                name: 'Studio',
                date: 'start',
                endDate: 'end',
                mode: 'week',
                default: true,
              },
            ],
            children: [
              ev(
                'fr-kick',
                'Harbour Co kickoff',
                '2026-12-07',
                '10:00',
                '11:30',
                'Prep: scope doc, rate card, and send the NDA first.',
              ),
              ev(
                'fr-nrev',
                'Nordlicht review',
                '2026-12-09',
                '14:00',
                '15:00',
                'Prep: bring the status of invoice INV-103.',
              ),
              ev(
                'fr-qhand',
                'Quill handover',
                '2026-12-11',
                '11:00',
                '11:30',
                'Prep: final files.',
              ),
            ],
          }),
        ],
      }),
    },
    files: [
      {
        parent: 'fr-home',
        name: 'Harbour Co contract.pdf',
        pdf: [
          'Harbour Co services agreement.',
          'Day rate 380 GBP.',
          'Payment terms: 30 days from invoice.',
          'Notice period 14 days.',
        ],
        id: 'fr-contract',
      },
      {
        parent: 'fr-home',
        name: 'Nordlicht terms.docx',
        docx: [
          'Nordlicht GmbH terms.',
          'Invoices are payable in EUR within 30 days.',
          'Late payment fee: 2% of the invoice per month.',
        ],
        id: 'fr-nterms',
      },
    ],
  };
}
