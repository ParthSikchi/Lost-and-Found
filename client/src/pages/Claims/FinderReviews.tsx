import { useEffect, useState } from "react";
import { collection, getDocs, query, where } from "firebase/firestore";
import { auth, db } from "../../firebase.js";
import type { Claim } from "../../types/claim.js";
import { callBackend } from "../../services/backend.js";
import { confirmReturn, reviewClaim } from "../../services/firestore/claims.js";

export function DisputeAction({ claim, onDone }: { claim: Claim; onDone(): void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (claim.reviewMode !== "finder") return null;
  if (claim.dispute) return <p>Administrator help requested: {claim.dispute.reason}</p>;
  return <details><summary>Request administrator help</summary>
    <p>Reporting a dispute transfers review and return confirmation to an administrator.</p>
    <form onSubmit={async event => {
      event.preventDefault(); setBusy(true); setError("");
      try { await callBackend("reportClaimDispute", { claimId: claim.id, reason }); onDone(); }
      catch (failure) { setError(failure instanceof Error ? failure.message : "Unable to report dispute."); }
      finally { setBusy(false); }
    }}>
      <label>Explain the dispute<textarea required minLength={20} maxLength={2000} value={reason} onChange={event => setReason(event.target.value)} /></label>
      <button className="secondary-button" disabled={busy || reason.trim().length < 20}>Report dispute</button>
      {error && <p role="alert">{error}</p>}
    </form>
  </details>;
}

function Review({ claim, itemName, returned, onDone }: { claim: Claim; itemName: string; returned: boolean; onDone(): void }) {
  const [identity, setIdentity] = useState(false), [ownership, setOwnership] = useState(false);
  const [note, setNote] = useState(""), [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function act(status: "approved" | "rejected" | "more_proof_required" | "returned") {
    setBusy(true); setError("");
    try {
      if (status === "returned") await confirmReturn(claim.id);
      else await reviewClaim(db, auth, claim.id, status, reason, undefined, { identityChecked: identity, ownershipChecked: ownership, note });
      onDone();
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Unable to update claim."); }
    finally { setBusy(false); }
  }
  return <article className="claim-card"><div className="claim-content">
    <h3>{itemName}</h3><p>{returned ? "Returned" : claim.status.replaceAll("_", " ")}</p>
    <p><strong>Ownership proof:</strong> {claim.proofText}</p>
    {claim.proofImageUrls.map((url, index) => /^https:\/\//.test(url) ? <a key={index} href={url} target="_blank" rel="noreferrer">View proof {index + 1} </a> : null)}
    {error && <p role="alert">{error}</p>}
    {!returned && !claim.dispute && claim.status === "pending" && <fieldset disabled={busy}>
      <legend>Verify the claimant before approving</legend>
      <label><input type="checkbox" checked={identity} onChange={event => setIdentity(event.target.checked)} /> I checked the claimant's identity.</label>
      <label><input type="checkbox" checked={ownership} onChange={event => setOwnership(event.target.checked)} /> I checked independent ownership evidence, such as a receipt, serial number or hidden identifying detail.</label>
      <label>Verification note<textarea minLength={20} maxLength={2000} value={note} onChange={event => setNote(event.target.value)} /></label>
      <button className="primary-button" disabled={!identity || !ownership || note.trim().length < 20} onClick={() => void act("approved")}>Approve claim</button>
      <button className="secondary-button" onClick={() => void act("more_proof_required")}>Request more proof</button>
      <label>Rejection reason<textarea maxLength={2000} value={reason} onChange={event => setReason(event.target.value)} /></label>
      <button className="secondary-button" disabled={!reason.trim()} onClick={() => void act("rejected")}>Reject claim</button>
    </fieldset>}
    {!returned && !claim.dispute && claim.status === "approved" && <details><summary>Confirm item return</summary>
      <p>Only confirm after physically handing the item to the verified owner. This closes chat and phone sharing.</p>
      <button className="primary-button" disabled={busy} onClick={() => void act("returned")}>I handed the item to the owner</button>
    </details>}
    {!returned && <DisputeAction claim={claim} onDone={onDone} />}
  </div></article>;
}

export default function FinderReviews() {
  const [rows, setRows] = useState<{ claim: Claim; itemName: string; returned: boolean }[]>([]);
  const [error, setError] = useState(""), [loading, setLoading] = useState(true), [version, setVersion] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true); setError("");
    async function load() {
      const reports = await getDocs(query(collection(db, "foundItems"), where("finderId", "==", auth.currentUser!.uid)));
      const groups = await Promise.all(reports.docs.map(async report => {
        const claims = await getDocs(query(collection(db, "claims"), where("foundItemId", "==", report.id)));
        return claims.docs.map(snapshot => ({ claim: { ...snapshot.data(), id: snapshot.id } as Claim, itemName: report.get("itemName") as string, returned: report.get("status") === "returned" }));
      }));
      if (active) setRows(groups.flat().filter(row => row.claim.reviewMode === "finder"));
    }
    void load().catch(failure => { if (active) setError(failure instanceof Error ? failure.message : "Unable to load finder reviews."); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [version]);
  return <section aria-label="Claims for items you found"><h2>Claims for items you found</h2>
    <button className="secondary-button" onClick={() => setVersion(value => value + 1)}>Refresh finder reviews</button>
    {loading && <p>Loading finder reviews...</p>}{error && <p role="alert">{error}</p>}
    {!loading && !error && !rows.length && <p>No claims assigned to you for verification.</p>}
    {rows.map(row => <Review key={row.claim.id} {...row} onDone={() => setVersion(value => value + 1)} />)}
  </section>;
}
