export interface OrgSettings {
  allowNegativeStock: boolean;
  requireTransferApproval: boolean;
  requireAdjustmentApproval: boolean;
  preventSelfApproval: boolean;
}

export const DEFAULT_SETTINGS: OrgSettings = {
  allowNegativeStock: false,
  requireTransferApproval: true,
  requireAdjustmentApproval: true,
  preventSelfApproval: true,
};

export const readSettings = (json: unknown): OrgSettings => ({ ...DEFAULT_SETTINGS, ...(json as Partial<OrgSettings>) });
