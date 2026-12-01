export type Role = 'admin' | 'user' | string;

export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
  avatar?: unknown;
  createdAt?: string;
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
  accountId?: string | null;
  accountName?: string;
  accountGenerated?: boolean;
  assignable?: boolean;
}

export type FinancialScope = 'personal' | 'shared';

export interface Household {
  id: string | null;
  name: string | null;
  role: 'owner' | 'admin' | 'member' | null;
  inactive: boolean;
  archived: boolean;
  canRequest: boolean;
  requestStatus: string | null;
  codeExpiresAt: string | null;
  members: Array<{ id: string; name: string; avatar?: unknown; active: boolean; role: 'owner' | 'admin' | 'member' }>;
  requests: Array<{ id: string; name: string; avatar?: unknown }>;
}

export interface FamilyMovement {
  id: string;
  type: 'gasto' | 'ingreso';
  cents: number;
  description: string;
  date: string;
  categoryId: string | null;
  memberId: string | null;
  authorId: string | null;
  authorName: string | null;
  canDelete: boolean;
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
  memberId?: string | null;
  memberName?: string;
  isAnt?: boolean;
  category?: Category;
  member?: Member | null;
  visibility?: FinancialScope;
  personalCategory?: string;
  authorName?: string;
  canEdit?: boolean;
}

export interface Period { year: number; month: number }
export interface MonthlyTotal extends Period { from: string; to: string; spent: number; income: number }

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
  categoryBudgetTotal?: number;
  settings?: { currency: string; alertPct: number };
  available: number | null;
  pct: number | null;
  txCount: number;
  antTotal: number;
  antCount: number;
  byCategory: Array<Category & { spent: number }>;
  byMember?: Array<Member & { spent: number }>;
  unassigned?: { spent: number; count: number };
  daily?: Array<{ date: string; amount: number }>;
}
