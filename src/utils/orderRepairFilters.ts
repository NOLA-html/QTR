import { normalizeRepairStage } from '../../server/orderLogic.ts';

export const ADMIN_ORDER_CATEGORY_FILTERS = [
  'All',
  'Pending',
  'Processing',
  'Completed',
  'Cancelled'
] as const;

export type AdminOrderCategoryFilter = (typeof ADMIN_ORDER_CATEGORY_FILTERS)[number];

export const ADMIN_REPAIR_CATEGORY_FILTERS = [
  'All',
  'Awaiting inspection',
  'Diagnosing',
  'Awaiting parts',
  'In repair',
  'Ready for collection',
  'Completed'
] as const;

export type AdminRepairCategoryFilter = (typeof ADMIN_REPAIR_CATEGORY_FILTERS)[number];

const ORDER_PROCESSING_STAGES = new Set<string>([
  'Order confirmed',
  'Parts being sourced',
  'Waiting for parts',
  'All parts received',
  'Assembly started',
  'PC assembly completed',
  'Post-build testing',
  'Stress testing',
  'Gaming FPS testing',
  'Final quality check',
  'Ready for collection or dispatch'
]);

export function matchesOrderCategoryFilter(
  status: string | undefined | null,
  filter: AdminOrderCategoryFilter
): boolean {
  if (filter === 'All') return true;
  const normalized = String(status || 'Order received').trim();
  if (filter === 'Pending') return normalized === 'Order received';
  if (filter === 'Processing') return ORDER_PROCESSING_STAGES.has(normalized);
  if (filter === 'Completed') return normalized === 'Completed or collected';
  if (filter === 'Cancelled') return normalized === 'Cancelled';
  return true;
}

export function matchesRepairCategoryFilter(
  status: string | undefined | null,
  filter: AdminRepairCategoryFilter
): boolean {
  if (filter === 'All') return true;
  const stage = normalizeRepairStage(status);
  switch (filter) {
    case 'Awaiting inspection':
      return stage === 'Received';
    case 'Diagnosing':
      return stage === 'Diagnosing' || stage === 'Awaiting Customer Approval';
    case 'Awaiting parts':
      return stage === 'Waiting for Parts';
    case 'In repair':
      return stage === 'Repairing';
    case 'Ready for collection':
      return stage === 'Ready for Collection or Return';
    case 'Completed':
      return stage === 'Completed';
    default:
      return true;
  }
}
