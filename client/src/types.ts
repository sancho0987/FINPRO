export type Role = 'admin' | 'user' | string;

export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
  avatar?: unknown;
}

export interface Settings {
  householdName: string;
  currency: string;
  cutoffDay: number;
  alertPct: number;
  antLimit: number;
  monthlyBudget: number;
}

export interface PersonalFinanceSettings {
  monthlyBudget: number;
  antLimit: number;
  categoryBudgets: Array<{ name: string; budget: number }>;
}

export interface Category {
  id: string;
  name: string;
  emoji: string;
  color: string;
  budget: number;
  isAnt?: boolean;
}

export interface Member {
  id: string;
  name: string;
  role: string;
  emoji: string;
  color: string;
  avatar?: unknown;
}

export interface Transaction {
  id: string;
  type: 'gasto' | 'ingreso';
  amount: number;
  date: string;
  description?: string;
  note?: string;
  categoryId?: string;
  categoryName?: string;
  categoryEmoji?: string;
  categoryColor?: string;
  memberId?: string;
  memberName?: string;
  isAnt?: boolean;
  category?: Category;
  member?: Member | null;
}

export interface Period { year: number; month: number }

export interface Bootstrap {
  user: User;
  settings: Settings;
  categories: Category[];
  members: Member[];
  householdId?: string | null;
  householdRole?: string | null;
  sharedHouseholds?: boolean;
  hasTransactions: boolean;
  demoEnabled?: boolean;
}

export interface Summary {
  spent: number;
  income: number;
  balance: number;
  budgetTotal: number;
  monthlyBudget?: number;
  available: number;
  pct: number;
  txCount: number;
  antTotal: number;
  antCount: number;
  byCategory: Array<Category & { spent: number }>;
  byMember?: Array<Member & { spent: number }>;
  unassigned?: { spent: number; count: number };
  daily?: Array<{ date: string; spent: number; income: number }>;
}
