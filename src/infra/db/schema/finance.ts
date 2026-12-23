import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";

/**
 * Modelo v2 — partidas dobradas.
 * Convenções: uuid · dinheiro em *_cents bigint · datas de negócio em `date` (texto AAAA-MM-DD)
 * · carimbos em timestamptz · owner_id em TODA tabela de negócio (isolamento por dona; RLS na V2).
 */
const id = () => uuid("id").primaryKey().defaultRandom();
const owner = () =>
  text("owner_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" });
const money = (name: string) => bigint(name, { mode: "number" });
const day = (name: string) => date(name, { mode: "string" });
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const userSettings = pgTable("user_settings", {
  ownerId: text("owner_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  cycleStartDay: integer("cycle_start_day").notNull().default(10),
  reserveMonths: integer("reserve_months").notNull().default(6),
  /** Parte da ajuda do familiar que é receita sua (RN-09). */
  relativeIncomeCents: money("relative_income_cents").notNull().default(0),
  onboardedAt: timestamp("onboarded_at", { withTimezone: true }),
  lastSurplusCheck: day("last_surplus_check"),
});

export const person = pgTable("person", {
  id: id(),
  ownerId: owner(),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["self", "family", "other"] }).notNull(),
  /** Papel no domínio: o familiar (caixa de terceiro) ou parceiro (acertos). */
  role: text("role", { enum: ["relative", "partner", "other"] }).notNull().default("other"),
  userId: text("user_id"),
  createdAt: createdAt(),
});

export const ledgerAccount = pgTable(
  "ledger_account",
  {
    id: id(),
    ownerId: owner(),
    kind: text("kind", { enum: ["asset", "liability", "income", "expense", "equity"] }).notNull(),
    subtype: text("subtype", {
      enum: ["bank", "investment", "cash", "credit_card", "third_party_cash", "person_balance", "category", "opening"],
    }).notNull(),
    name: text("name").notNull(),
    parentId: uuid("parent_id"),
    isEssential: boolean("is_essential").notNull().default(false),
    personId: uuid("person_id").references(() => person.id),
    archived: boolean("archived").notNull().default(false),
    sort: integer("sort").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("ledger_account_owner_idx").on(t.ownerId, t.subtype)],
);

export const bankAccountDetail = pgTable("bank_account_detail", {
  ledgerAccountId: uuid("ledger_account_id")
    .primaryKey()
    .references(() => ledgerAccount.id, { onDelete: "cascade" }),
  institution: text("institution").notNull(),
  holdsThirdParty: boolean("holds_third_party").notNull().default(false),
});

export const cardDetail = pgTable("card_detail", {
  ledgerAccountId: uuid("ledger_account_id")
    .primaryKey()
    .references(() => ledgerAccount.id, { onDelete: "cascade" }),
  paymentAccountId: uuid("payment_account_id").references(() => ledgerAccount.id),
  dueDay: integer("due_day").notNull(),
  closingOffset: integer("closing_offset").notNull(),
  closingOffsetUnit: text("closing_offset_unit", { enum: ["business_days", "calendar_days"] }).notNull(),
  dueAdjustment: text("due_adjustment", { enum: ["next", "previous", "none"] }).notNull().default("next"),
  plannedPaymentRule: text("planned_payment_rule", { enum: ["on_due", "on_payday", "fixed_day"] }).notNull().default("on_due"),
  plannedPaymentDay: integer("planned_payment_day"),
  closingDayGoesToNext: boolean("closing_day_goes_to_next").notNull().default(true),
  creditLimitCents: money("credit_limit_cents"),
});

export const cycle = pgTable(
  "cycle",
  {
    id: id(),
    ownerId: owner(),
    startDate: day("start_date").notNull(),
    endDate: day("end_date").notNull(),
    status: text("status", { enum: ["open", "closed"] }).notNull().default("open"),
    closedAt: timestamp("closed_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("cycle_owner_start_uq").on(t.ownerId, t.startDate)],
);

export const invoice = pgTable(
  "invoice",
  {
    id: id(),
    ownerId: owner(),
    cardAccountId: uuid("card_account_id")
      .notNull()
      .references(() => ledgerAccount.id),
    referenceMonth: day("reference_month").notNull(),
    closingDateEst: day("closing_date_est").notNull(),
    closingDateActual: day("closing_date_actual"),
    dueDate: day("due_date").notNull(),
    plannedPaymentDate: day("planned_payment_date").notNull(),
    status: text("status", { enum: ["open", "closed", "paid"] }).notNull().default("open"),
  },
  (t) => [uniqueIndex("invoice_card_month_uq").on(t.cardAccountId, t.referenceMonth)],
);

export const recurrence = pgTable("recurrence", {
  id: id(),
  ownerId: owner(),
  description: text("description").notNull(),
  /** { kind, postings: [{ accountId, ratio, settleMode? }] } — proporções do valor. */
  entryTemplate: jsonb("entry_template").notNull(),
  amountMode: text("amount_mode", { enum: ["fixed", "variable"] }).notNull(),
  amountCents: money("amount_cents").notNull(),
  frequency: text("frequency", { enum: ["monthly", "weekly"] }).notNull(),
  day: integer("day"),
  weekday: integer("weekday"),
  businessDayRule: text("business_day_rule", { enum: ["previous", "next", "none"] }).notNull().default("none"),
  isSalary: boolean("is_salary").notNull().default(false),
  /** Conta de caixa da recorrência (para conciliação e projeção). */
  cashAccountId: uuid("cash_account_id").references(() => ledgerAccount.id),
  startsOn: day("starts_on").notNull(),
  endsOn: day("ends_on"),
  maxOccurrences: integer("max_occurrences"),
  active: boolean("active").notNull().default(true),
  createdAt: createdAt(),
});

export const installmentPlan = pgTable("installment_plan", {
  id: id(),
  ownerId: owner(),
  description: text("description").notNull(),
  purchaseDate: day("purchase_date").notNull(),
  totalCents: money("total_cents").notNull(),
  installments: integer("installments").notNull(),
  cardAccountId: uuid("card_account_id").references(() => ledgerAccount.id),
  paidByPersonId: uuid("paid_by_person_id").references(() => person.id),
  categoryAccountId: uuid("category_account_id")
    .notNull()
    .references(() => ledgerAccount.id),
  /** { personAccountId, myPercent, settleMode } ou null */
  splitTemplate: jsonb("split_template"),
  cancelledFromNumber: integer("cancelled_from_number"),
  createdAt: createdAt(),
});

export const entry = pgTable(
  "entry",
  {
    id: id(),
    ownerId: owner(),
    date: day("date").notNull(),
    cycleId: uuid("cycle_id")
      .notNull()
      .references(() => cycle.id),
    kind: text("kind", {
      enum: [
        "purchase",
        "income",
        "transfer",
        "card_payment",
        "refund",
        "third_party_in",
        "third_party_out",
        "surplus_release",
        "settlement",
        "investment_yield",
        "opening_balance",
        "adjustment",
      ],
    }).notNull(),
    description: text("description").notNull(),
    notes: text("notes"),
    status: text("status", { enum: ["planned", "confirmed", "discarded"] }).notNull().default("confirmed"),
    source: text("source", { enum: ["manual", "import", "generated"] }).notNull().default("manual"),
    recurrenceId: uuid("recurrence_id").references(() => recurrence.id),
    /** Data original da ocorrência (a data do lançamento pode mudar ao confirmar). */
    recurrenceDate: day("recurrence_date"),
    installmentPlanId: uuid("installment_plan_id").references(() => installmentPlan.id),
    installmentNumber: integer("installment_number"),
    refundOfEntryId: uuid("refund_of_entry_id"),
    isSalary: boolean("is_salary").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedReason: text("deleted_reason"),
  },
  (t) => [
    index("entry_owner_date_idx").on(t.ownerId, t.date),
    index("entry_owner_cycle_idx").on(t.ownerId, t.cycleId),
    index("entry_recurrence_idx").on(t.recurrenceId),
    uniqueIndex("entry_recurrence_occurrence_uq").on(t.recurrenceId, t.recurrenceDate).where(sql`${t.recurrenceId} is not null`),
  ],
);

export const posting = pgTable(
  "posting",
  {
    id: id(),
    ownerId: owner(),
    entryId: uuid("entry_id")
      .notNull()
      .references(() => entry.id, { onDelete: "cascade" }),
    ledgerAccountId: uuid("ledger_account_id")
      .notNull()
      .references(() => ledgerAccount.id),
    amountCents: money("amount_cents").notNull(),
    invoiceId: uuid("invoice_id").references(() => invoice.id),
    settleMode: text("settle_mode", { enum: ["item", "cycle"] }),
    settledByEntryId: uuid("settled_by_entry_id"),
  },
  (t) => [
    index("posting_entry_idx").on(t.entryId),
    index("posting_account_idx").on(t.ledgerAccountId),
    index("posting_invoice_idx").on(t.invoiceId),
    check("posting_amount_nonzero", sql`${t.amountCents} <> 0`),
  ],
);

export const envelope = pgTable("envelope", {
  id: id(),
  ownerId: owner(),
  name: text("name").notNull(),
  accountId: uuid("account_id").references(() => ledgerAccount.id),
  startedOn: day("started_on").notNull(),
  archived: boolean("archived").notNull().default(false),
});

export const envelopeCategory = pgTable(
  "envelope_category",
  {
    envelopeId: uuid("envelope_id")
      .notNull()
      .references(() => envelope.id, { onDelete: "cascade" }),
    categoryAccountId: uuid("category_account_id")
      .notNull()
      .references(() => ledgerAccount.id),
  },
  (t) => [uniqueIndex("envelope_category_uq").on(t.envelopeId, t.categoryAccountId)],
);

export const envelopeAmount = pgTable(
  "envelope_amount",
  {
    id: id(),
    envelopeId: uuid("envelope_id")
      .notNull()
      .references(() => envelope.id, { onDelete: "cascade" }),
    effectiveFrom: day("effective_from").notNull(),
    amountCents: money("amount_cents").notNull(),
  },
  (t) => [uniqueIndex("envelope_amount_uq").on(t.envelopeId, t.effectiveFrom)],
);

export const importBatch = pgTable(
  "import_batch",
  {
    id: id(),
    ownerId: owner(),
    sourceAccountId: uuid("source_account_id")
      .notNull()
      .references(() => ledgerAccount.id),
    format: text("format").notNull(),
    fileHash: text("file_hash").notNull(),
    importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow(),
    summary: jsonb("summary"),
  },
  (t) => [uniqueIndex("import_batch_file_uq").on(t.ownerId, t.fileHash)],
);

export const importLine = pgTable(
  "import_line",
  {
    id: id(),
    ownerId: owner(),
    batchId: uuid("batch_id")
      .notNull()
      .references(() => importBatch.id, { onDelete: "cascade" }),
    sourceAccountId: uuid("source_account_id")
      .notNull()
      .references(() => ledgerAccount.id),
    externalId: text("external_id"),
    lineHash: text("line_hash").notNull(),
    date: day("date").notNull(),
    amountCents: money("amount_cents").notNull(),
    rawDescription: text("raw_description").notNull(),
    status: text("status", { enum: ["new", "matched", "review", "ignored"] }).notNull(),
    entryId: uuid("entry_id").references(() => entry.id),
    matchReason: text("match_reason"),
    /** Candidatos sugeridos para a revisão. */
    candidates: jsonb("candidates"),
  },
  (t) => [
    uniqueIndex("import_line_hash_uq").on(t.sourceAccountId, t.lineHash),
    uniqueIndex("import_line_external_uq").on(t.sourceAccountId, t.externalId),
    index("import_line_status_idx").on(t.ownerId, t.status),
  ],
);

export const categorizationRule = pgTable("categorization_rule", {
  id: id(),
  ownerId: owner(),
  pattern: text("pattern").notNull(),
  matchField: text("match_field").notNull().default("description"),
  categoryAccountId: uuid("category_account_id")
    .notNull()
    .references(() => ledgerAccount.id),
  priority: integer("priority").notNull().default(100),
  active: boolean("active").notNull().default(true),
  createdAt: createdAt(),
});

export const balanceSnapshot = pgTable("balance_snapshot", {
  id: id(),
  ownerId: owner(),
  accountId: uuid("account_id")
    .notNull()
    .references(() => ledgerAccount.id),
  date: day("date").notNull(),
  balanceCents: money("balance_cents").notNull(),
  source: text("source", { enum: ["manual", "import"] }).notNull(),
  createdAt: createdAt(),
});

export const holiday = pgTable(
  "holiday",
  {
    id: id(),
    ownerId: owner(),
    date: day("date").notNull(),
    name: text("name").notNull(),
    scope: text("scope", { enum: ["extra"] }).notNull().default("extra"),
  },
  (t) => [uniqueIndex("holiday_owner_date_uq").on(t.ownerId, t.date)],
);

export const auditLog = pgTable(
  "audit_log",
  {
    id: id(),
    ownerId: owner(),
    entity: text("entity").notNull(),
    entityId: text("entity_id").notNull(),
    action: text("action").notNull(),
    before: jsonb("before"),
    after: jsonb("after"),
    reason: text("reason"),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("audit_owner_idx").on(t.ownerId, t.at)],
);

/** Troca pendente do segredo TOTP (correção da auditoria nº 1): o 2FA antigo vale até a troca. */
export const twoFactorRotation = pgTable("two_factor_rotation", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  encryptedSecret: text("encrypted_secret").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  attempts: integer("attempts").notNull().default(0),
});
