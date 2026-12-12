// Claim via one conditional UPDATE. Never put an attempted operation back into pending.
export async function runClaimedApproval<T extends { ok: boolean }>(
  claim: () => Promise<boolean>,
  execute: () => Promise<T>,
  finish: (success: boolean) => Promise<boolean>,
) {
  const stopped = (error: string) => ({ ok: false as const, error });
  try {
    if (!await claim()) return stopped("Approval changed or already claimed. No additional attempt was made.");
  } catch {
    return stopped("Could not reserve the approval. No provider call was made by this request.");
  }
  let result: T;
  try {
    result = await execute();
  } catch {
    await finish(false).catch(() => false);
    return stopped("Outcome unknown. Check the provider before retrying.");
  }
  if (!await finish(result.ok).catch(() => false)) {
    return stopped((result.ok ? "The provider step reported success." : "The provider outcome is unconfirmed.") +
      " Could not save the outcome. Check the provider before retrying.");
  }
  return result;
}
