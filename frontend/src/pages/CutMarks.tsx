import { Fragment } from "react";

/** Short marks just outside a page of cards (badges, item cards), in line with every
 * edge, to cut along. Printed only. */
export function CutMarks({ across, down }: { across: number; down: number }) {
  const mark = "absolute hidden bg-black print:block";
  const at = (n: number) => Array.from({ length: n + 1 }, (_, i) => `${(i / n) * 100}%`);
  return (
    <>
      {at(across).map((x) => (
        <Fragment key={`x${x}`}>
          <span className={`${mark} -top-[0.2in] h-[0.16in] w-px -translate-x-1/2`} style={{ left: x }} />
          <span className={`${mark} -bottom-[0.2in] h-[0.16in] w-px -translate-x-1/2`} style={{ left: x }} />
        </Fragment>
      ))}
      {at(down).map((y) => (
        <Fragment key={`y${y}`}>
          <span className={`${mark} -left-[0.2in] h-px w-[0.16in] -translate-y-1/2`} style={{ top: y }} />
          <span className={`${mark} -right-[0.2in] h-px w-[0.16in] -translate-y-1/2`} style={{ top: y }} />
        </Fragment>
      ))}
    </>
  );
}
