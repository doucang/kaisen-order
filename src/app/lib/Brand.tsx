/**
 * The shop's name in the header and on the front photo. A shop called 浦月 gets its sign lettering
 * (the same outlines the sign maker has); any other shop gets its name in type.
 */
export const hasMark = (nameZh: string) => nameZh.trim() === "浦月";

export function BrandName({ nameZh, name, tagline }: { nameZh: string; name: string; tagline?: string }) {
  if (!hasMark(nameZh)) return <b>{name}</b>;
  return (
    <b>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/puyue-mark.svg" alt={name} width={71} height={34} />
      {tagline && <small>{tagline}</small>}
    </b>
  );
}
