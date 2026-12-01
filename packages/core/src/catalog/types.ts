export type SellType = "standard" | "made_to_order" | "service";
export const SELL_TYPES: readonly SellType[] = ["standard", "made_to_order", "service"];

export interface CatalogCategory {
  id: string;
  name: string;
  parentId: string | null;
  active: boolean;
  sort: number;
}

export interface OptionValue {
  id: string;
  groupId: string;
  name: string;
  priceDeltaMinor: number;
  sort: number;
  active: boolean;
  available: boolean;
}

export interface OptionGroup {
  id: string;
  name: string;
  mode: "single" | "multiple";
  required: boolean;
  minSelect: number;
  maxSelect: number | null;
  sort: number;
  active: boolean;
  values: OptionValue[];
}

export interface VariantAxisValue {
  axis: string;
  value: string;
}

export interface Variant {
  id: string;
  productId: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  priceMinor: number;
  costMinor: number;
  axes: VariantAxisValue[];
  sort: number;
  active: boolean;
  available: boolean;
}

export interface ItemTemplate {
  id: string;
  name: string;
  sellType: SellType;
  axes: string[];
  optionGroupIds: string[];
  attributes: Record<string, string>;
  active: boolean;
}
