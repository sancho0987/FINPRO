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
  activeInvite: { code: string | null; expiresAt: string; uses: number; maxUses: number; pendingRequests: number } | null;
  members: Array<{ id: string; name: string; avatar?: unknown; active: boolean; role: 'owner' | 'admin' | 'member' }>;
  requests: Array<{ id: string; name: string; avatar?: unknown }>;
}

export interface FamilyMovement {
  id: string;
  type: 'gasto' | 'ingreso';
  cents: number;
  description: string;
  note?: string;
  date: string;
  categoryId: string | null;
  memberId: string | null;
  authorId: string | null;
  authorName: string | null;
  canEdit: boolean;
  canDelete: boolean;
}

export interface HouseholdSettlement {
  mode: 'equal' | 'custom';
  totalExpenses: number;
  settleable: number;
  unattributed: number;
  members: Array<{ userId: string; name: string; avatar?: unknown; sharePct: number | null; paid: number; expected: number; net: number }>;
  transfers: Array<{ fromUserId: string; fromName: string; toUserId: string; toName: string; amount: number }>;
}

export interface RecurringExpense {
  id: string;
  categoryId: string;
  memberId: string | null;
  description: string;
  amount: number;
  dueDay: number;
  isActive: boolean;
  lastAppliedPeriod: string | null;
  applied: boolean;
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
  period: MonthlyTotal;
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
