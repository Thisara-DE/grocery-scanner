// What a tab shows until its feature exists. The tab is already in the bar, so the address
// works and a later task only has to swap this page out.

export function NotBuiltTab({ message }: { message: string }) {
  return <p>{message}</p>;
}
