// Shared GS1 types. Task 3 adds the element-string parsing functions to this file.

export type DateKind =
  | 'manufactured'
  | 'packed'
  | 'best_before'
  | 'sell_by'
  | 'use_by'
  | 'expiry'
  | 'use_by_or_expiry'
  | 'other';
export type DatePrecision = 'day' | 'month' | 'year';
export interface Gs1Element {
  ai: string;
  raw_value: string;
  status: 'parsed' | 'ambiguous' | 'invalid';
}
export interface Gs1Field {
  value: string;
  status: 'parsed' | 'ambiguous';
}
export interface Gs1Date {
  date_kind: DateKind;
  raw_encoded_value: string;
  normalized_date: string;
  precision: 'day' | 'month';
}
export interface ReadOptions {
  referenceYear?: number;
  separatorTrusted?: boolean;
}
