import Link from "next/link";

/**
 * The page shown for an address that does not exist.
 *
 * It keeps the dashboard's own frame and says what happened in plain words, then offers the two places a
 * person most likely wanted. No nav item is marked current, because the person is on none of them.
 */
export default function NotFound() {
  return (
    <main className="wrap">
      <header className="page-head">
        <h1>That page doesn&rsquo;t exist.</h1>
        <p className="rest">The address may be mistyped, or from an older version of the dashboard.</p>
      </header>
      <div className="acts">
        <Link className="btn go" href="/">
          Go to Chief of Staff
        </Link>
        <Link className="btn" href="/requests/">
          See the requests
        </Link>
      </div>
    </main>
  );
}
