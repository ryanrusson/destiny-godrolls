"use client";

import { useEffect, useState } from "react";
import {
  DimTag,
  DIM_TAGS,
  DIM_TAG_HINTS,
  DIM_TAG_LABELS,
  DIM_TAG_STYLES,
} from "@/lib/types";
import {
  partitionDimTagChoices,
  buildDimAnnotations,
  buildDimQuery,
  DimItemAnnotation,
  DimTaggable,
  DIM_NOTE_PREFIX,
  instanceIdsByTag,
} from "@/lib/dim-tags";
import { useDimTagOverrides } from "./DimTagContext";

interface DimTagPanelProps {
  /** Every item currently in scope — the panel exports what you're looking at */
  items: DimTaggable[];
  /** Describes the current filter, so the counts aren't mistaken for the vault */
  scopeLabel: string;
  /** What an item is called in this view, e.g. "weapon" or "armor piece" */
  itemNoun?: string;
  /** Demo mode has no Bungie session, so direct sync is unavailable */
  isDemo?: boolean;
}

/** Existing DIM annotations from /api/dim/preview, keyed by instance id. */
type ExistingTags = Record<string, { tag: string | null; notes: string | null }>;

interface SyncPlan {
  /** Annotations that will be pushed (tag sets and tag clears) */
  annotations: DimItemAnnotation[];
  /** Items whose DIM tag differs from the suggestion (pushed only when overwriting) */
  conflicts: number;
  /** Notes withheld because the item has a hand-written DIM note */
  protectedNotes: number;
  /** Untag choices that will clear an auto-tag in DIM */
  cleared: number;
  /** Untag choices skipped because the item's DIM tag isn't this app's */
  untagProtected: number;
  perTag: Record<DimTag, number>;
}

/**
 * Only overwrite DIM tags the user hasn't set differently, and never clobber a
 * note this app didn't write. Untag choices clear an item's annotation only
 * when its DIM note carries the [VJ] prefix, so hand-set tags survive.
 */
function buildSyncPlan(
  items: DimTaggable[],
  untaggedIds: string[],
  existing: ExistingTags,
  overwrite: boolean
): SyncPlan {
  const annotations: DimItemAnnotation[] = [];
  let conflicts = 0;
  let protectedNotes = 0;
  let cleared = 0;
  let untagProtected = 0;
  const perTag = Object.fromEntries(DIM_TAGS.map((t) => [t, 0])) as Record<
    DimTag,
    number
  >;

  for (const annotation of buildDimAnnotations(items)) {
    const current = existing[annotation.id];
    if (current?.tag && current.tag !== annotation.tag) {
      conflicts += 1;
      if (!overwrite) continue;
    }
    if (
      annotation.notes &&
      current?.notes &&
      !current.notes.startsWith(DIM_NOTE_PREFIX)
    ) {
      protectedNotes += 1;
      delete annotation.notes;
    }
    annotations.push(annotation);
    if (annotation.tag) perTag[annotation.tag] += 1;
  }

  for (const id of untaggedIds) {
    const current = existing[id];
    if (current?.notes?.startsWith(DIM_NOTE_PREFIX)) {
      annotations.push({ id, tag: null, notes: null });
      cleared += 1;
    } else if (current?.tag) {
      // Tagged in DIM but not by this app — leave it alone
      untagProtected += 1;
    }
    // No annotation in DIM: nothing to clear
  }

  return { annotations, conflicts, protectedNotes, cleared, untagProtected, perTag };
}

type SyncState =
  | { step: "idle" }
  | { step: "loading" }
  | { step: "unconfigured" }
  | { step: "confirm"; existing: ExistingTags }
  | { step: "syncing"; existing: ExistingTags }
  | { step: "done"; tagged: number; failed: number; errors: string[] }
  | { step: "untagLoading" }
  | { step: "untagConfirm"; existing: ExistingTags }
  | { step: "untagging"; existing: ExistingTags; tag: DimTag }
  | { step: "untagDone"; tag: DimTag; cleared: number; failed: number }
  | { step: "error"; message: string };

/**
 * Instance ids per tag for the annotations this app wrote to DIM, identified
 * by the [VJ] note prefix. Hand-set tags never carry that prefix, so a bulk
 * untag can only ever remove our own work.
 */
function autoTaggedByTag(existing: ExistingTags): Record<DimTag, string[]> {
  const byTag = Object.fromEntries(DIM_TAGS.map((t) => [t, [] as string[]])) as Record<
    DimTag,
    string[]
  >;
  for (const [id, annotation] of Object.entries(existing)) {
    if (
      annotation.tag &&
      DIM_TAGS.includes(annotation.tag as DimTag) &&
      annotation.notes?.startsWith(DIM_NOTE_PREFIX)
    ) {
      byTag[annotation.tag as DimTag].push(id);
    }
  }
  return byTag;
}

/**
 * Turns the analysis into something you can act on in DIM. Two paths:
 * "Sync to DIM" pushes the suggested tags straight into DIM Sync, and each
 * tag's search query (`id:… or id:…`) can be copied for manual bulk tagging.
 */
export default function DimTagPanel({
  items: suggestedItems,
  scopeLabel,
  itemNoun = "weapon",
  isDemo = false,
}: DimTagPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [copiedTag, setCopiedTag] = useState<DimTag | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const [sync, setSync] = useState<SyncState>({ step: "idle" });
  const [overwrite, setOverwrite] = useState(false);
  /** null = not probed yet; cheap ?check=1 call on first expand */
  const [dimConfigured, setDimConfigured] = useState<boolean | null>(null);

  useEffect(() => {
    if (!expanded || isDemo || dimConfigured !== null) return;
    let cancelled = false;
    fetch("/api/dim/preview?check=1")
      .then((res) => res.json())
      .then((data: { configured?: boolean }) => {
        if (!cancelled) setDimConfigured(Boolean(data.configured));
      })
      .catch(() => {
        // Leave it unknown; the sync flow still reports errors on its own
        if (!cancelled) setDimConfigured(null);
      });
    return () => {
      cancelled = true;
    };
  }, [expanded, isDemo, dimConfigured]);

  // The user's manual tag choices (made on the item cards) win everywhere:
  // the counts, the copy queries, and the sync all use the effective tags.
  // Items set to "No Tag" are pulled out so the sync can clear them instead.
  const { overrides } = useDimTagOverrides();
  const { tagged: items, untaggedIds } = partitionDimTagChoices(
    suggestedItems,
    overrides
  );
  const overrideCount = suggestedItems.filter(
    (item) =>
      overrides[item.itemInstanceId] !== undefined &&
      overrides[item.itemInstanceId] !== item.suggestedTag
  ).length;

  const byTag = instanceIdsByTag(items);
  const tagsWithItems = DIM_TAGS.filter((tag) => byTag[tag].length > 0);

  const copyQuery = async (tag: DimTag) => {
    const query = buildDimQuery(byTag[tag]);
    try {
      await navigator.clipboard.writeText(query);
      setCopyFailed(false);
      setCopiedTag(tag);
      setTimeout(() => setCopiedTag(null), 2000);
    } catch {
      setCopyFailed(true);
    }
  };

  const startSync = async () => {
    setSync({ step: "loading" });
    try {
      const res = await fetch("/api/dim/preview");
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || "Couldn't read your DIM tags");
      }
      const data = (await res.json()) as { configured: boolean; tags: ExistingTags };
      if (!data.configured) {
        setDimConfigured(false);
        setSync({ step: "unconfigured" });
        return;
      }
      setOverwrite(false);
      setSync({ step: "confirm", existing: data.tags });
    } catch (err) {
      setSync({
        step: "error",
        message: err instanceof Error ? err.message : "Couldn't reach DIM",
      });
    }
  };

  const confirmSync = async (existing: ExistingTags) => {
    const plan = buildSyncPlan(items, untaggedIds, existing, overwrite);
    setSync({ step: "syncing", existing });
    try {
      const res = await fetch("/api/dim/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ updates: plan.annotations }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || "Sync failed");
      }
      setSync({
        step: "done",
        tagged: data.tagged ?? 0,
        failed: data.failed ?? 0,
        errors: data.errors ?? [],
      });
    } catch (err) {
      setSync({
        step: "error",
        message: err instanceof Error ? err.message : "Sync failed",
      });
    }
  };

  const startUntag = async () => {
    setSync({ step: "untagLoading" });
    try {
      const res = await fetch("/api/dim/preview");
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || "Couldn't read your DIM tags");
      }
      const data = (await res.json()) as { configured: boolean; tags: ExistingTags };
      if (!data.configured) {
        setDimConfigured(false);
        setSync({ step: "unconfigured" });
        return;
      }
      setSync({ step: "untagConfirm", existing: data.tags });
    } catch (err) {
      setSync({
        step: "error",
        message: err instanceof Error ? err.message : "Couldn't reach DIM",
      });
    }
  };

  const confirmUntag = async (existing: ExistingTags, tag: DimTag) => {
    const ids = autoTaggedByTag(existing)[tag];
    setSync({ step: "untagging", existing, tag });
    try {
      const res = await fetch("/api/dim/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          // Clearing both tag and note removes the whole auto-annotation
          updates: ids.map((id) => ({ id, tag: null, notes: null })),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || "Untag failed");
      }
      setSync({
        step: "untagDone",
        tag,
        cleared: data.tagged ?? 0,
        failed: data.failed ?? 0,
      });
    } catch (err) {
      setSync({
        step: "error",
        message: err instanceof Error ? err.message : "Untag failed",
      });
    }
  };

  if (suggestedItems.length === 0) return null;

  const plan =
    sync.step === "confirm" || sync.step === "syncing"
      ? buildSyncPlan(items, untaggedIds, sync.existing, overwrite)
      : null;

  return (
    <div className="mb-6 bg-gray-900/50 border border-gray-800 rounded-xl overflow-hidden">
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full px-5 py-3 flex items-center justify-between gap-3 text-left hover:bg-gray-900/80 transition-colors"
      >
        <div className="flex items-center gap-3 flex-wrap">
          <span className="text-sm font-semibold text-gray-200">DIM Tagging</span>
          <div className="flex items-center gap-1.5 flex-wrap">
            {tagsWithItems.map((tag) => (
              <span
                key={tag}
                className={`text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded border ${DIM_TAG_STYLES[tag]}`}
              >
                {DIM_TAG_LABELS[tag]} {byTag[tag].length}
              </span>
            ))}
          </div>
        </div>
        <svg
          viewBox="0 0 24 24"
          className={`w-4 h-4 text-gray-500 shrink-0 transition-transform ${
            expanded ? "rotate-180" : ""
          }`}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
        </svg>
      </button>

      {expanded && (
        <div className="px-5 pb-5 pt-1 border-t border-gray-800 space-y-3">
          <p className="text-xs text-gray-500">
            Suggested tags for the {items.length} {itemNoun}
            {items.length !== 1 ? "s" : ""} currently in view ({scopeLabel})
            {overrideCount > 0 && (
              <span className="text-sky-400">
                , including {overrideCount} you set manually
              </span>
            )}
            . Click any tag on a card to change it. Sync the tags straight into
            DIM, or copy a query, paste it into DIM&apos;s search bar, and
            bulk-tag the results from the item actions menu.
          </p>

          {/* Upfront notice when this deployment has no DIM API key */}
          {!isDemo && dimConfigured === false && (
            <div className="bg-amber-950/30 border border-amber-800/40 rounded-lg px-3 py-2">
              <p className="text-xs font-medium text-amber-300">
                Direct DIM sync isn&apos;t available on this site yet
              </p>
              <p className="text-[11px] text-amber-500/90 mt-0.5">
                This deployment doesn&apos;t have a DIM API key configured. You
                can still tag everything in DIM with the copy queries below.
              </p>
            </div>
          )}

          {/* Direct DIM Sync */}
          {!isDemo && dimConfigured !== false && (
            <div className="bg-gray-900 border border-gray-800 rounded-lg px-3 py-2 space-y-2">
              {(sync.step === "idle" ||
                sync.step === "loading" ||
                sync.step === "error" ||
                sync.step === "done" ||
                sync.step === "untagLoading" ||
                sync.step === "untagDone" ||
                sync.step === "unconfigured") && (
                <>
                  <div className="flex items-center gap-3 justify-between">
                    <div className="min-w-0">
                      <p className="text-xs text-gray-300 font-medium">Sync to DIM</p>
                      <p className="text-[11px] text-gray-500">
                        Writes these tags to your DIM account (DIM Sync). Tags you
                        set differently in DIM are left alone unless you say so.
                      </p>
                    </div>
                    <button
                      onClick={startSync}
                      disabled={sync.step === "loading" || sync.step === "untagLoading"}
                      className="px-2.5 py-1 rounded-lg text-xs font-medium border border-blue-800 bg-blue-950/50 text-blue-300 hover:text-blue-100 hover:border-blue-600 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                    >
                      {sync.step === "loading" ? "Checking DIM…" : "Sync to DIM"}
                    </button>
                  </div>
                  <div className="flex items-center gap-3 justify-between border-t border-gray-800/60 pt-2">
                    <div className="min-w-0">
                      <p className="text-xs text-gray-300 font-medium">
                        Remove auto-tags
                      </p>
                      <p className="text-[11px] text-gray-500">
                        Clears tags this app set in DIM (identified by their{" "}
                        {DIM_NOTE_PREFIX} note), one category at a time. Tags you
                        set yourself are never touched.
                      </p>
                    </div>
                    <button
                      onClick={startUntag}
                      disabled={sync.step === "loading" || sync.step === "untagLoading"}
                      className="px-2.5 py-1 rounded-lg text-xs font-medium border border-gray-700 text-gray-300 hover:text-white hover:border-gray-600 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                    >
                      {sync.step === "untagLoading" ? "Checking DIM…" : "Untag…"}
                    </button>
                  </div>
                </>
              )}

              {sync.step === "unconfigured" && (
                <p className="text-xs text-amber-400">
                  Direct sync isn&apos;t configured on this server (missing DIM
                  API key) — use the copy queries below instead.
                </p>
              )}

              {sync.step === "error" && (
                <p className="text-xs text-red-400">{sync.message}</p>
              )}

              {sync.step === "done" && (
                <p className="text-xs text-green-400">
                  Updated {sync.tagged} item{sync.tagged !== 1 ? "s" : ""} in DIM
                  {sync.failed > 0 && (
                    <span className="text-amber-400">
                      {" "}
                      · {sync.failed} failed
                      {sync.errors.length > 0 ? ` (${sync.errors[0]})` : ""}
                    </span>
                  )}
                  . Refresh DIM to see them.
                </p>
              )}

              {sync.step === "untagDone" && (
                <p className="text-xs text-green-400">
                  Removed the {DIM_TAG_LABELS[sync.tag].toLowerCase()} tag from{" "}
                  {sync.cleared} item{sync.cleared !== 1 ? "s" : ""} in DIM
                  {sync.failed > 0 && (
                    <span className="text-amber-400"> · {sync.failed} failed</span>
                  )}
                  . Refresh DIM to see it.
                </p>
              )}

              {(sync.step === "untagConfirm" || sync.step === "untagging") && (
                (() => {
                  const vjByTag = autoTaggedByTag(sync.existing);
                  const tagsWithAuto = DIM_TAGS.filter((t) => vjByTag[t].length > 0);
                  return (
                    <div className="space-y-2">
                      {tagsWithAuto.length === 0 ? (
                        <p className="text-xs text-gray-400">
                          No auto-tags found in DIM — nothing with a{" "}
                          {DIM_NOTE_PREFIX} note is currently tagged.
                        </p>
                      ) : (
                        <>
                          <p className="text-xs text-gray-300">
                            Auto-tags currently in DIM (across your whole
                            account). Pick a category to clear — this removes the
                            tag and its {DIM_NOTE_PREFIX} note:
                          </p>
                          {tagsWithAuto.map((tag) => (
                            <div
                              key={tag}
                              className="flex items-center gap-3 justify-between bg-gray-950/50 border border-gray-800 rounded-lg px-3 py-1.5"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded border shrink-0 ${DIM_TAG_STYLES[tag]}`}
                                >
                                  {DIM_TAG_LABELS[tag]}
                                </span>
                                <span className="text-xs text-gray-400">
                                  {vjByTag[tag].length} item
                                  {vjByTag[tag].length !== 1 ? "s" : ""}
                                </span>
                              </div>
                              <button
                                onClick={() => confirmUntag(sync.existing, tag)}
                                disabled={sync.step === "untagging"}
                                className="px-2.5 py-1 rounded-lg text-xs font-medium border border-red-900 bg-red-950/40 text-red-300 hover:text-red-100 hover:border-red-700 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                              >
                                {sync.step === "untagging" && sync.tag === tag
                                  ? "Untagging…"
                                  : "Untag"}
                              </button>
                            </div>
                          ))}
                        </>
                      )}
                      <button
                        onClick={() => setSync({ step: "idle" })}
                        disabled={sync.step === "untagging"}
                        className="px-2.5 py-1 rounded-lg text-xs font-medium border border-gray-700 text-gray-400 hover:text-gray-200 transition-colors disabled:opacity-50"
                      >
                        {tagsWithAuto.length === 0 ? "Close" : "Cancel"}
                      </button>
                    </div>
                  );
                })()
              )}

              {(sync.step === "confirm" || sync.step === "syncing") && plan && (
                <div className="space-y-2">
                  <p className="text-xs text-gray-300">
                    Ready to tag{" "}
                    <span className="font-semibold">
                      {plan.annotations.length - plan.cleared}
                    </span>{" "}
                    {itemNoun}
                    {plan.annotations.length - plan.cleared !== 1 ? "s" : ""} in
                    DIM:{" "}
                    {DIM_TAGS.filter((t) => plan.perTag[t] > 0)
                      .map((t) => `${plan.perTag[t]} ${DIM_TAG_LABELS[t].toLowerCase()}`)
                      .join(", ") || "none"}
                    {plan.cleared > 0 && (
                      <>
                        {" "}
                        — and remove the auto-tag from{" "}
                        <span className="font-semibold">{plan.cleared}</span>
                      </>
                    )}
                    .
                  </p>
                  {plan.untagProtected > 0 && (
                    <p className="text-[11px] text-gray-500">
                      {plan.untagProtected} &quot;No Tag&quot; choice
                      {plan.untagProtected !== 1 ? "s" : ""} skipped — those tags
                      were set in DIM by you, not this app.
                    </p>
                  )}
                  {plan.conflicts > 0 && (
                    <label className="flex items-center gap-2 text-[11px] text-amber-400 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={overwrite}
                        onChange={(e) => setOverwrite(e.target.checked)}
                        className="accent-amber-500"
                      />
                      Overwrite {plan.conflicts} item
                      {plan.conflicts !== 1 ? "s" : ""} you tagged differently in
                      DIM {overwrite ? "" : "(currently skipped)"}
                    </label>
                  )}
                  {plan.protectedNotes > 0 && (
                    <p className="text-[11px] text-gray-500">
                      {plan.protectedNotes} hand-written DIM note
                      {plan.protectedNotes !== 1 ? "s" : ""} will be left
                      untouched.
                    </p>
                  )}
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => confirmSync(sync.existing)}
                      disabled={sync.step === "syncing" || plan.annotations.length === 0}
                      className="px-2.5 py-1 rounded-lg text-xs font-medium border border-green-800 bg-green-950/50 text-green-300 hover:text-green-100 hover:border-green-600 transition-colors disabled:opacity-50"
                    >
                      {sync.step === "syncing" ? "Syncing…" : "Confirm sync"}
                    </button>
                    <button
                      onClick={() => setSync({ step: "idle" })}
                      disabled={sync.step === "syncing"}
                      className="px-2.5 py-1 rounded-lg text-xs font-medium border border-gray-700 text-gray-400 hover:text-gray-200 transition-colors disabled:opacity-50"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="space-y-2">
            {tagsWithItems.map((tag) => (
              <div
                key={tag}
                className="flex items-center gap-3 justify-between bg-gray-900 border border-gray-800 rounded-lg px-3 py-2"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span
                    className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded border shrink-0 ${DIM_TAG_STYLES[tag]}`}
                  >
                    {DIM_TAG_LABELS[tag]}
                  </span>
                  <div className="min-w-0">
                    <p className="text-xs text-gray-300">
                      {byTag[tag].length} {itemNoun}
                      {byTag[tag].length !== 1 ? "s" : ""}
                    </p>
                    <p className="text-[11px] text-gray-500 truncate">
                      {DIM_TAG_HINTS[tag]}
                    </p>
                  </div>
                </div>

                <button
                  onClick={() => copyQuery(tag)}
                  className="px-2.5 py-1 rounded-lg text-xs font-medium border border-gray-700 text-gray-300 hover:text-white hover:border-gray-600 transition-colors whitespace-nowrap shrink-0"
                >
                  {copiedTag === tag ? "Copied!" : "Copy DIM search"}
                </button>
              </div>
            ))}
          </div>

          {copyFailed && (
            <p className="text-xs text-amber-400">
              Couldn&apos;t reach the clipboard — your browser may block it outside a
              secure context.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
