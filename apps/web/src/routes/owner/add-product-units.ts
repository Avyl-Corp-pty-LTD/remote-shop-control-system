/** Units a new physical product can use, with the number of decimals the server allows for each. */
export const ADD_PRODUCT_UNITS = [
  { code: 'each', label: 'Each', decimals: 0 },
  { code: 'litre', label: 'Litre', decimals: 3 },
  { code: 'pack', label: 'Pack', decimals: 0 },
  { code: 'tray', label: 'Tray', decimals: 0 },
  { code: 'bag', label: 'Bag', decimals: 0 },
] as const;
