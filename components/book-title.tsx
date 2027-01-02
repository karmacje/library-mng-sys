/** "Title: Subtitle" on two lines. Without a subtitle, only the title. */
export function BookTitle({ title }: { title: string }) {
  const at = title.indexOf(": ");
  if (at < 1) return <span className="line-clamp-3 wrap-anywhere">{title}</span>;
  return (
    <>
      <span className="line-clamp-3 wrap-anywhere">
        {title.slice(0, at)}
        {/* Not seen, but still read aloud and copied. */}
        <span className="text-[0px]">: </span>
      </span>
      <span className="line-clamp-3 text-sm font-normal wrap-anywhere text-muted lg:text-xs">{title.slice(at + 2)}</span>
    </>
  );
}
