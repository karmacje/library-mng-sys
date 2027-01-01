const VARIANTS = {
  primary: "border-green bg-green text-paper hover:bg-green-dark",
  secondary: "border-line bg-paper text-green hover:bg-tint",
  danger: "border-danger bg-danger text-paper hover:bg-danger/90",
  plain: "border-transparent text-green hover:bg-tint",
};
export type Variant = keyof typeof VARIANTS;

/** For a link that looks like a button. */
export const buttonClass = (variant: Variant = "primary") =>
  "inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center gap-2 rounded-xl border px-4 py-2 " +
  "text-sm font-medium aria-disabled:cursor-not-allowed aria-disabled:opacity-60 " +
  VARIANTS[variant];
