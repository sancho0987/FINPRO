import type { Category, FamilyMovement } from '../../types';
type NamedPerson = { id: string; name: string };
type Total = { spent: number; count: number };
type Breakdown = NamedPerson & { cents: number; share: number };
export function familyPeople(movements: FamilyMovement[], members: NamedPerson[], byAuthor: boolean): Map<string, string>;
export function assignmentTotals(movements: FamilyMovement[]): Map<string, Total>;
export function calculateFamily(movements: FamilyMovement[], people: Map<string, string>, categories: Map<string, Category>, filters: { member: string; category: string; byAuthor: boolean }): {
  spent: number; income: number; balance: number; count: number; members: Breakdown[];
  categories: Array<Breakdown & { color: string }>; history: FamilyMovement[];
};
