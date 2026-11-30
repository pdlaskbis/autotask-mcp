// Lazy-loaded picklist cache for Autotask field values (queues, statuses, priorities, etc.)

import { Logger } from '../utils/logger.js';

export interface PicklistValue {
  value: string;
  label: string;
  isDefaultValue?: boolean;
  sortOrder?: number;
  isActive?: boolean;
  isSystem?: boolean;
  parentValue?: string;
}

export interface FieldInfo {
  name: string;
  dataType: string;
  length?: number;
  isRequired: boolean;
  isReadOnly: boolean;
  isQueryable: boolean;
  isReference: boolean;
  referenceEntityType?: string;
  isPickList: boolean;
  picklistValues?: PicklistValue[];
  picklistParentValueField?: string;
}

/** Default lifetime of a cached entity's field info: 15 minutes. */
export const DEFAULT_PICKLIST_TTL_MS = 15 * 60 * 1000;

/**
 * Resolve the cache lifetime from PICKLIST_CACHE_TTL_MS. Unset, empty or not a
 * non-negative number -> the default. 0 turns caching off (every call goes live).
 */
export function resolvePicklistTtl(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_PICKLIST_TTL_MS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_PICKLIST_TTL_MS;
}

export class PicklistCache {
  // 2026-11-29: entries used to live until the container restarted. A sub-issue
  // reactivated in Autotask (504 GDAP) kept reading inactive all day, and two
  // retired issue types kept reading active after they were turned off. Entries
  // now expire after ttlMs, and a failed or empty load is never cached.
  private cache: Map<string, { fields: FieldInfo[]; loadedAt: number }> = new Map();
  private loading: Map<string, Promise<FieldInfo[]>> = new Map();
  private logger: Logger;
  private getFieldInfoFn: (entityType: string) => Promise<FieldInfo[]>;
  private ttlMs: number;
  private now: () => number;

  constructor(
    logger: Logger,
    getFieldInfoFn: (entityType: string) => Promise<FieldInfo[]>,
    ttlMs: number = resolvePicklistTtl(process.env.PICKLIST_CACHE_TTL_MS),
    now: () => number = Date.now
  ) {
    this.logger = logger;
    this.getFieldInfoFn = getFieldInfoFn;
    this.ttlMs = ttlMs;
    this.now = now;
  }

  /**
   * Get field info for an entity type (lazy-loaded, cached)
   */
  async getFields(entityType: string): Promise<FieldInfo[]> {
    // Return cached if still fresh
    const hit = this.cache.get(entityType);
    if (hit && this.now() - hit.loadedAt < this.ttlMs) {
      return hit.fields;
    }

    // If already loading, wait for that promise
    if (this.loading.has(entityType)) {
      return this.loading.get(entityType)!;
    }

    // Start loading
    const loadPromise = this.loadFields(entityType);
    this.loading.set(entityType, loadPromise);

    try {
      const fields = await loadPromise;
      // Never cache a failed or empty load: it would hide every picklist for the TTL.
      if (fields.length > 0 && this.ttlMs > 0) {
        this.cache.set(entityType, { fields, loadedAt: this.now() });
      } else {
        this.cache.delete(entityType);
      }
      return fields;
    } finally {
      this.loading.delete(entityType);
    }
  }

  /**
   * Get picklist values for a specific field on an entity type
   */
  async getPicklistValues(entityType: string, fieldName: string): Promise<PicklistValue[]> {
    const fields = await this.getFields(entityType);
    const field = fields.find(f => f.name.toLowerCase() === fieldName.toLowerCase());

    if (!field || !field.isPickList || !field.picklistValues) {
      return [];
    }

    return field.picklistValues.filter(v => v.isActive !== false);
  }

  /**
   * Get queues (picklist values for the queueID field on Tickets)
   */
  async getQueues(): Promise<PicklistValue[]> {
    return this.getPicklistValues('Tickets', 'queueID');
  }

  /**
   * Get ticket statuses
   */
  async getTicketStatuses(): Promise<PicklistValue[]> {
    return this.getPicklistValues('Tickets', 'status');
  }

  /**
   * Get ticket priorities
   */
  async getTicketPriorities(): Promise<PicklistValue[]> {
    return this.getPicklistValues('Tickets', 'priority');
  }

  /**
   * Clear cache (e.g., if picklist values change)
   */
  clearCache(entityType?: string): void {
    if (entityType) {
      this.cache.delete(entityType);
    } else {
      this.cache.clear();
    }
  }

  private async loadFields(entityType: string): Promise<FieldInfo[]> {
    this.logger.debug(`Loading field info for entity: ${entityType}`);
    try {
      const fields = await this.getFieldInfoFn(entityType);
      this.logger.debug(`Loaded ${fields.length} fields for ${entityType}`);
      return fields;
    } catch (error) {
      this.logger.error(`Failed to load field info for ${entityType}:`, error);
      return [];
    }
  }
}
