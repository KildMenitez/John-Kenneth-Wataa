export type ThemeMode = 'light' | 'dark';
export type UserRole = 'admin' | 'customer';
export type FulfillmentMethod = 'Delivery' | 'Pick-up';
export type OrderStatus = 'Pending' | 'Out for Delivery' | 'Completed' | 'Cancelled';

export interface PublicCustomerAccount {
  fullName: string;
  username: string;
  gmail: string;
  phone: string;
  address: string;
  theme: ThemeMode;
}

export interface CustomerRecord {
  name: string;
  roundCount: number;
  slimCount: number;
  totalAmountSpent: number;
  totalCashTendered: number;
  totalChangeReceived: number;
  date: string;
  time: string;
  dateTime: string;
}

export interface HistoryEntry {
  name: string;
  items: number;
  roundQty: number;
  slimQty: number;
  total: number;
  status: string;
  note: string | null;
  date: string;
  time: string;
  dateTime: string;
}

export interface OnlineOrder {
  id: string;
  customerName: string;
  customerUsername: string;
  phone: string;
  address: string;
  roundQty: number;
  slimQty: number;
  items: number;
  total: number;
  fulfillment: FulfillmentMethod;
  paymentMethod: string;
  note: string;
  status: OrderStatus;
  date: string;
  time: string;
  dateTime: string;
  completedAt?: string;
  feedbackRating?: number | null;
  feedbackComment?: string | null;
  feedbackAt?: string | null;
  timestamp: number;
}

export interface StationState {
  rev: number;
  lifetime: {
    sales: number;
    refills: number;
  };
  activeCustomers: CustomerRecord[];
  history: HistoryEntry[];
  customerOrders: OnlineOrder[];
  account: PublicCustomerAccount | null;
}

export interface JohnKenAnswer {
  title: string;
  bullets: string[];
  footer?: string;
}

export interface ApkInfo {
  available: boolean;
  fileName: string | null;
  sizeBytes: number;
  updatedAt: string | null;
}

