/** Deterministic FNV-1a 32-bit hash rendered as eight lowercase hex chars. */
export declare function stableHash8(input: string): string;
/** True when the input contains at least one Unicode letter or digit. */
export declare function hasWorkspaceNameChars(input: string): boolean;
/** Opaque `<fallback>-<8 hex>` name for inputs without a usable ASCII slug. */
export declare function workspaceNameFallback(input: string, fallback?: string): string;
