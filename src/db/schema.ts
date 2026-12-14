import { relations } from 'drizzle-orm';
import {
  bigint,
  doublePrecision,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  fullName: text('full_name').notNull(),
  username: text('username').notNull().unique(),
  phone: text('phone').notNull().default(''),
  address: text('address').notNull().default(''),
  passwordHash: text('password_hash'),
  role: text('role').notNull().default('customer'), // 'admin' | 'customer'
  theme: text('theme').notNull().default('light'), // 'light' | 'dark'
  createdAt: timestamp('created_at').defaultNow(),
});

export const stationSettings = pgTable('station_settings', {
  id: integer('id').primaryKey(),
  revision: integer('revision').notNull().default(1),
  lifetimeSales: doublePrecision('lifetime_sales').notNull().default(0),
  lifetimeRefills: integer('lifetime_refills').notNull().default(0),
  adminPasswordHash: text('admin_password_hash'),
  updatedAt: timestamp('updated_at').defaultNow(),
});

export const customers = pgTable('customers', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
  name: text('name').notNull().unique(),
  roundCount: integer('round_count').notNull().default(0),
  slimCount: integer('slim_count').notNull().default(0),
  totalAmountSpent: doublePrecision('total_amount_spent').notNull().default(0),
  totalCashTendered: doublePrecision('total_cash_tendered').notNull().default(0),
  totalChangeReceived: doublePrecision('total_change_received').notNull().default(0),
  date: text('date').notNull(),
  time: text('time').notNull(),
  dateTime: text('date_time').notNull(),
  updatedAt: timestamp('updated_at').defaultNow(),
});

export const transactions = pgTable('transactions', {
  id: serial('id').primaryKey(),
  customerId: integer('customer_id').references(() => customers.id, { onDelete: 'cascade' }),
  userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  items: integer('items').notNull(),
  roundQty: integer('round_qty').notNull(),
  slimQty: integer('slim_qty').notNull(),
  total: doublePrecision('total').notNull(),
  status: text('status').notNull().default('Paid'),
  note: text('note'),
  date: text('date').notNull(),
  time: text('time').notNull(),
  dateTime: text('date_time').notNull(),
  createdAt: timestamp('created_at').defaultNow(),
});

export const onlineOrders = pgTable('online_orders', {
  id: serial('id').primaryKey(),
  orderCode: text('order_code').notNull().unique(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  customerName: text('customer_name').notNull(),
  customerUsername: text('customer_username').notNull(),
  phone: text('phone').notNull(),
  address: text('address').notNull(),
  roundQty: integer('round_qty').notNull(),
  slimQty: integer('slim_qty').notNull(),
  items: integer('items').notNull(),
  total: doublePrecision('total').notNull(),
  fulfillment: text('fulfillment').notNull(),
  paymentMethod: text('payment_method').notNull().default('Cash'),
  note: text('note').notNull().default(''),
  status: text('status').notNull().default('Pending'),
  date: text('date').notNull(),
  time: text('time').notNull(),
  dateTime: text('date_time').notNull(),
  completedAt: text('completed_at'),
  feedbackRating: integer('feedback_rating'),
  feedbackComment: text('feedback_comment'),
  feedbackAt: text('feedback_at'),
  timestampMs: bigint('timestamp_ms', { mode: 'number' }).notNull(),
  createdAt: timestamp('created_at').defaultNow(),
});

export const usersRelations = relations(users, ({ many }) => ({
  customers: many(customers),
  transactions: many(transactions),
  onlineOrders: many(onlineOrders),
}));

export const customersRelations = relations(customers, ({ one, many }) => ({
  user: one(users, {
    fields: [customers.userId],
    references: [users.id],
  }),
  transactions: many(transactions),
}));

export const transactionsRelations = relations(transactions, ({ one }) => ({
  customer: one(customers, {
    fields: [transactions.customerId],
    references: [customers.id],
  }),
  user: one(users, {
    fields: [transactions.userId],
    references: [users.id],
  }),
}));

export const onlineOrdersRelations = relations(onlineOrders, ({ one }) => ({
  user: one(users, {
    fields: [onlineOrders.userId],
    references: [users.id],
  }),
}));
