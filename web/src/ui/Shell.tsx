import type { ReactNode } from "react";

/** The frame around both pages. */
export function Shell({ link, children }: { link: [string, string]; children: ReactNode }) {
  const [href, name] = link;
  return (
    <>
      <header className="top">
        <img src="/rook.svg" alt="" width="32" height="32" />
        <span className="name">Rook</span>
        <nav>
          <a href={href}>{name}</a>
        </nav>
      </header>
      <main>{children}</main>
      <footer>
        This runs on Stellar’s test network, so the dollars aren’t real. The code hasn’t been
        audited.
      </footer>
    </>
  );
}
