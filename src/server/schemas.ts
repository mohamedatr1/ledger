import { z } from "zod";
import { isSupportedCurrency } from "@/lib/money";

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the YYYY-MM-DD date format");
const moneyString = z.string().trim().min(1, "Amount is required").max(40);
const optionalText = z.string().trim().max(5000).optional().nullable();

export const loginSchema = z.object({
  email: z.string().trim().min(3).max(200),
  password: z.string().min(1).max(200),
});

export const orgCreateSchema = z.object({
  name: z.string().trim().min(2).max(120),
  baseCurrency: z
    .string()
    .trim()
    .length(3)
    .refine((value) => isSupportedCurrency(value), {
      message: "Unsupported currency. Use a supported 3-letter ISO code (e.g. USD, EUR, DZD)",
    }),
  timezone: z.string().trim().max(60).optional(),
  invoicePrefix: z.string().trim().max(8).optional(),
});

export const switchOrgSchema = z.object({ orgId: z.string().min(3).max(60) });

export const customerSchema = z.object({
  name: z.string().trim().min(2).max(160),
  email: z.string().trim().max(200).optional().nullable(),
  phone: z.string().trim().max(60).optional().nullable(),
  externalRef: z.string().trim().max(80).optional().nullable(),
  billingAddress: z.string().trim().max(500).optional().nullable(),
  notes: optionalText,
});

export const customerUpdateSchema = customerSchema.partial().extend({
  status: z.enum(["active", "archived"]).optional(),
});

export const invoiceCreateSchema = z.object({
  customerId: z.string().min(3),
  number: z.string().trim().max(40).optional().nullable(),
  issueDate: isoDate,
  dueDate: isoDate,
  taxRateBps: z.number().int().min(0).max(10000).optional(),
  notes: optionalText,
  status: z.enum(["draft", "issued"]).optional(),
  lines: z
    .array(
      z.object({
        description: z.string().trim().min(1).max(300),
        quantity: z.number().int().min(1).max(1_000_000),
        unitPrice: moneyString,
      }),
    )
    .min(1)
    .max(50),
});

export const invoiceCancelSchema = z.object({ reason: z.string().trim().min(3).max(500) });
export const invoiceAdjustSchema = z.object({
  amount: moneyString,
  reason: z.string().trim().min(3).max(500),
});

export const paymentCreateSchema = z.object({
  customerId: z.string().min(3).optional().nullable(),
  amount: moneyString,
  method: z.enum(["bank_transfer", "card", "cash", "check", "direct_debit", "other"]),
  receivedAt: z.string().trim().max(40).optional().nullable(),
  reference: z.string().trim().max(200).optional().nullable(),
  notes: optionalText,
  idempotencyKey: z.string().trim().min(8).max(120).optional().nullable(),
});

export const allocationSchema = z.object({
  invoiceId: z.string().min(3),
  amount: moneyString,
});

export const refundSchema = z.object({
  amount: moneyString,
  reason: z.string().trim().min(3).max(500),
});

export const reasonSchema = z.object({ reason: z.string().trim().min(3).max(500) });

export const importMappingSchema = z.object({
  hasHeader: z.boolean(),
  date: z.number().int().min(-1).max(99),
  description: z.number().int().min(-1).max(99),
  amount: z.number().int().min(-1).max(99),
  debit: z.number().int().min(-1).max(99),
  credit: z.number().int().min(-1).max(99),
  reference: z.number().int().min(-1).max(99),
  counterparty: z.number().int().min(-1).max(99),
  currency: z.number().int().min(-1).max(99),
  dateFormat: z.enum(["auto", "ymd", "dmy", "mdy"]),
});

export const importConfirmSchema = z.object({
  skipInvalid: z.boolean().optional(),
});

export const reconcileSchema = z.object({
  statementTransactionId: z.string().min(3),
  matches: z
    .array(z.object({ paymentId: z.string().min(3), amount: moneyString }))
    .min(1)
    .max(10),
  notes: optionalText,
  acknowledgeDuplicate: z.boolean().optional(),
  // No `origin` field: the source of a confirmation is decided inside the
  // service ("manual" for this endpoint; only the internal auto-reconcile
  // path may record "auto"), so callers cannot spoof an automatic origin.
});

export const rejectMatchSchema = z.object({
  statementTransactionId: z.string().min(3),
  notes: z.string().trim().min(3).max(1000),
  score: z.number().int().min(0).max(100).optional(),
});

export const recordFromStatementSchema = z.object({ statementTransactionId: z.string().min(3) });

export const unreconcileSchema = z.object({
  attemptId: z.string().min(3),
  reason: z.string().trim().min(3).max(500),
});

export const exceptionCreateSchema = z.object({
  type: z.enum([
    "unmatched_transaction",
    "ambiguous_match",
    "duplicate_candidate",
    "import_validation",
    "overpayment",
    "underpayment",
    "reversal",
    "suspicious_activity",
  ]),
  severity: z.enum(["low", "medium", "high", "critical"]),
  title: z.string().trim().min(3).max(200),
  description: z.string().trim().min(3).max(5000),
  subjectType: z.string().trim().max(60).optional().nullable(),
  subjectId: z.string().trim().max(80).optional().nullable(),
  assigneeUserId: z.string().trim().max(80).optional().nullable(),
});

export const exceptionUpdateSchema = z.object({
  status: z.enum(["open", "in_review", "resolved", "dismissed"]).optional(),
  severity: z.enum(["low", "medium", "high", "critical"]).optional(),
  assigneeUserId: z.string().trim().max(80).optional().nullable(),
  comment: z.string().trim().max(5000).optional().nullable(),
  resolutionNote: z.string().trim().max(2000).optional().nullable(),
});

export const commentSchema = z.object({ body: z.string().trim().min(2).max(5000) });

export const settingsSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  timezone: z.string().trim().max(60).optional(),
  invoicePrefix: z.string().trim().max(8).optional(),
  settings: z
    .object({
      autoReconcileEnabled: z.boolean().optional(),
      dateToleranceDays: z.number().int().min(0).max(30).optional(),
      duplicateWindowDays: z.number().int().min(0).max(90).optional(),
      autoReconcileMinScore: z.number().int().min(80).max(100).optional(),
    })
    .optional(),
});

export const memberInviteSchema = z.object({
  email: z.string().trim().max(200),
  name: z.string().trim().max(120).optional(),
  password: z.string().min(10).max(200).optional(),
  role: z.enum(["owner", "admin", "controller", "analyst", "viewer"]),
});

export const memberRoleSchema = z.object({
  role: z.enum(["owner", "admin", "controller", "analyst", "viewer"]),
});

export const webhookSchema = z.object({
  eventId: z.string().trim().min(3).max(120),
  type: z.enum(["payment.succeeded", "payment.refunded"]),
  provider: z.string().trim().min(2).max(40),
  data: z.object({
    transactionId: z.string().trim().min(2).max(200),
    paymentExternalId: z.string().trim().max(200).optional(),
    amount: moneyString,
    currency: z.string().trim().length(3),
    method: z.enum(["bank_transfer", "card", "cash", "check", "direct_debit", "other"]).optional(),
    reference: z.string().trim().max(200).optional(),
    receivedAt: z.string().trim().max(40).optional(),
    customerEmail: z.string().trim().max(200).optional(),
    customerName: z.string().trim().max(160).optional(),
  }),
});

export type InvoiceCreateBody = z.infer<typeof invoiceCreateSchema>;
export type PaymentCreateBody = z.infer<typeof paymentCreateSchema>;
export type ImportMappingBody = z.infer<typeof importMappingSchema>;
export type ReconcileBody = z.infer<typeof reconcileSchema>;
export type ExceptionCreateBody = z.infer<typeof exceptionCreateSchema>;
