"use client";

import { useState } from "react";
import {
  DimTagChoice,
  DIM_TAGS,
  DIM_TAG_HINTS,
  DIM_TAG_LABELS,
  DIM_TAG_STYLES,
  DIM_UNTAG_HINT,
  DIM_UNTAG_LABEL,
  DIM_UNTAG_STYLE,
} from "@/lib/types";
import { DimTaggable } from "@/lib/dim-tags";
import { useDimTagOverrides } from "./DimTagContext";

interface DimTagBadgeProps {
  item: DimTaggable;
}

/**
 * The item's DIM tag as a clickable badge: click to pick a different tag when
 * you disagree with the suggestion, or "Untag" to have the next sync remove
 * the item's auto-tag in DIM. The choice feeds the DIM Tagging panel's counts,
 * copy queries, and sync.
 */
export default function DimTagBadge({ item }: DimTagBadgeProps) {
  const { overrides, setOverride } = useDimTagOverrides();
  const [open, setOpen] = useState(false);

  const override = overrides[item.itemInstanceId];
  const effective: DimTagChoice = override ?? item.suggestedTag;
  const isOverridden = override !== undefined && override !== item.suggestedTag;

  const pick = (choice: DimTagChoice) => {
    setOverride(item.itemInstanceId, choice === item.suggestedTag ? null : choice);
    setOpen(false);
  };

  const badgeStyle =
    effective === "none" ? DIM_UNTAG_STYLE : DIM_TAG_STYLES[effective];
  const badgeLabel =
    effective === "none" ? DIM_UNTAG_LABEL : DIM_TAG_LABELS[effective];
  const badgeHint =
    effective === "none" ? DIM_UNTAG_HINT : DIM_TAG_HINTS[effective];

  return (
    <div className="relative">
      <button
        onClick={() => setOpen(!open)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        className={`flex items-center gap-1 text-xs font-bold px-2 py-0.5 rounded border uppercase cursor-pointer hover:brightness-125 transition-all ${badgeStyle}`}
        title={`DIM tag: ${badgeLabel} — ${badgeHint}. Click to change.`}
      >
        {badgeLabel}
        {isOverridden && <span title="Manually set">*</span>}
        <svg
          viewBox="0 0 24 24"
          className="w-2.5 h-2.5 opacity-70"
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
        </svg>
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-1 z-20 w-44 bg-gray-900 border border-gray-700 rounded-lg shadow-xl overflow-hidden">
          {DIM_TAGS.map((tag) => (
            <button
              key={tag}
              // onMouseDown so it fires before the badge's onBlur closes the menu
              onMouseDown={(e) => {
                e.preventDefault();
                pick(tag);
              }}
              className={`w-full flex items-center gap-2 px-2.5 py-1.5 text-left hover:bg-gray-800 transition-colors ${
                tag === effective ? "bg-gray-800/60" : ""
              }`}
            >
              <span
                className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded border shrink-0 ${DIM_TAG_STYLES[tag]}`}
              >
                {DIM_TAG_LABELS[tag]}
              </span>
              {tag === item.suggestedTag && (
                <span className="text-[10px] text-gray-500">suggested</span>
              )}
            </button>
          ))}
          <button
            onMouseDown={(e) => {
              e.preventDefault();
              pick("none");
            }}
            className={`w-full flex items-center gap-2 px-2.5 py-1.5 text-left border-t border-gray-800 hover:bg-gray-800 transition-colors ${
              effective === "none" ? "bg-gray-800/60" : ""
            }`}
            title={DIM_UNTAG_HINT}
          >
            <span
              className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded border shrink-0 ${DIM_UNTAG_STYLE}`}
            >
              {DIM_UNTAG_LABEL}
            </span>
            <span className="text-[10px] text-gray-500">untag in DIM</span>
          </button>
        </div>
      )}
    </div>
  );
}
