"use client";

import { useMemo, useState } from "react";
import {
  ArmorAnalysis,
  ArmorPiece,
  ArmorSlot,
  ARMOR_SLOT_LABELS,
  CLASS_NAMES,
} from "@/lib/types";
import { duplicatePerkComboGroups } from "@/lib/armor-analyzer";
import ArmorGroupCard from "./ArmorGroupCard";
import DimTagPanel from "./DimTagPanel";
import StatsBar from "./StatsBar";

type ArmorFilterMode =
  | "all"
  | "junk"
  | "review"
  | "tier5"
  | "legacy"
  | "exotics"
  | "dupeRolls";

const SLOT_OPTIONS: ArmorSlot[] = ["helmet", "gauntlets", "chest", "legs", "classItem"];

interface ArmorViewProps {
  armor: ArmorAnalysis;
  isDemo?: boolean;
}

export default function ArmorView({ armor, isDemo = false }: ArmorViewProps) {
  const [filter, setFilter] = useState<ArmorFilterMode>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [classFilter, setClassFilter] = useState<string>("all");
  const [slotFilter, setSlotFilter] = useState<string>("all");
  const [archetypeFilter, setArchetypeFilter] = useState<string>("all");
  const [tierFilter, setTierFilter] = useState<string>("all");
  const [armorSetFilter, setArmorSetFilter] = useState<string>("all");
  const [showAllArmor, setShowAllArmor] = useState(false);

  const baseGroups = showAllArmor ? armor.allArmorGroups : armor.duplicateGroups;

  // Every armor set present in the vault, for the set dropdown
  const setOptions = useMemo(() => {
    const names = new Set<string>();
    for (const group of armor.allArmorGroups) {
      for (const piece of group.pieces) {
        if (piece.setBonus) names.add(piece.setBonus.name);
      }
    }
    return [...names].sort();
  }, [armor]);

  // Archetypes actually present in the vault — Bungie keeps adding them, so
  // the dropdown follows the data instead of a hardcoded list
  const archetypeOptions = useMemo(() => {
    const names = new Set<string>();
    for (const group of armor.allArmorGroups) {
      for (const piece of group.pieces) {
        if (piece.archetype !== "Unknown") names.add(piece.archetype);
      }
    }
    return [...names].sort();
  }, [armor]);

  // Search/dropdown filters, applied before the status tabs, so tab counts and
  // stat tiles track the filters. Search and the set filter work at the piece
  // level: a group narrows to its matching pieces rather than showing every
  // copy because one matched.
  const groupsMatchingFilters = useMemo(() => {
    const q = searchQuery.toLowerCase();

    const pieceMatches = (p: ArmorPiece) => {
      if (armorSetFilter === "none" && p.setBonus) return false;
      if (armorSetFilter !== "all" && armorSetFilter !== "none" && p.setBonus?.name !== armorSetFilter)
        return false;
      if (q) {
        const match =
          p.name.toLowerCase().includes(q) ||
          p.archetype.toLowerCase().includes(q) ||
          p.exoticPerks?.some((perk) => perk.name.toLowerCase().includes(q)) ||
          p.setBonus?.name.toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    };
    const pieceLevelActive = Boolean(q) || armorSetFilter !== "all";

    const result = [];
    for (const group of baseGroups) {
      if (classFilter !== "all" && String(group.classType) !== classFilter) continue;
      if (slotFilter !== "all" && group.slot !== slotFilter) continue;
      if (
        archetypeFilter !== "all" &&
        !group.pieces.some((p) => p.archetype === archetypeFilter)
      )
        continue;
      if (tierFilter === "legacy" && !group.pieces.some((p) => p.isLegacy)) continue;
      if (
        tierFilter !== "all" &&
        tierFilter !== "legacy" &&
        !group.pieces.some((p) => String(p.gearTier) === tierFilter)
      )
        continue;

      if (!pieceLevelActive) {
        result.push(group);
        continue;
      }

      const pieces = group.pieces.filter(pieceMatches);
      if (pieces.length === 0) continue;
      result.push(
        pieces.length === group.pieces.length
          ? group
          : {
              ...group,
              pieces,
              keepRecommendations: group.keepRecommendations.filter((id) =>
                pieces.some((p) => p.itemInstanceId === id)
              ),
              junkRecommendations: group.junkRecommendations.filter((id) =>
                pieces.some((p) => p.itemInstanceId === id)
              ),
            }
      );
    }
    return result;
  }, [
    baseGroups,
    searchQuery,
    armorSetFilter,
    classFilter,
    slotFilter,
    archetypeFilter,
    tierFilter,
  ]);

  // Exotic class items that repeat a perk combo, one group per repeated combo
  const duplicateRollGroups = useMemo(
    () => groupsMatchingFilters.flatMap(duplicatePerkComboGroups),
    [groupsMatchingFilters]
  );

  // Status tab on top of the other filters
  const filteredGroups = useMemo(
    () =>
      filter === "dupeRolls"
        ? duplicateRollGroups
        : groupsMatchingFilters.filter((group) => {
        if (filter === "junk" && group.junkRecommendations.length === 0) return false;
        if (filter === "review" && !group.pieces.some((p) => p.verdict === "review"))
          return false;
        if (filter === "tier5" && !group.pieces.some((p) => p.gearTier === 5)) return false;
        if (filter === "legacy" && !group.pieces.some((p) => p.isLegacy)) return false;
        if (filter === "exotics" && !group.isExoticGroup) return false;
        return true;
      }),
    [groupsMatchingFilters, duplicateRollGroups, filter]
  );

  const hasActiveFilters =
    Boolean(searchQuery) ||
    classFilter !== "all" ||
    slotFilter !== "all" ||
    archetypeFilter !== "all" ||
    tierFilter !== "all" ||
    armorSetFilter !== "all";

  // Deduplicate pieces for the stat tiles and DIM export: a group can appear in
  // both the duplicates and all-armor lists, but a piece only belongs to one group.
  const visiblePieces = useMemo(
    () => [
      ...new Map(
        filteredGroups
          .flatMap((g) => g.pieces)
          .map((piece) => [piece.itemInstanceId, piece])
      ).values(),
    ],
    [filteredGroups]
  );

  const visibleJunkCount = visiblePieces.filter((p) => p.verdict === "junk").length;

  // Tab counts reflect the active search/dropdown filters (not the tab itself)
  const filterTabs: { mode: ArmorFilterMode; label: string; count: number; active: string }[] = [
    {
      mode: "all",
      label: showAllArmor ? "All Armor" : "All Duplicates",
      count: groupsMatchingFilters.length,
      active: "bg-gray-700 text-white",
    },
    {
      mode: "junk",
      label: "Has Junk",
      count: groupsMatchingFilters.filter((g) => g.junkRecommendations.length > 0).length,
      active: "bg-red-900/50 text-red-300",
    },
    {
      mode: "review",
      label: "Needs Review",
      count: groupsMatchingFilters.filter((g) =>
        g.pieces.some((p) => p.verdict === "review")
      ).length,
      active: "bg-amber-900/50 text-amber-300",
    },
    {
      mode: "tier5",
      label: "Tier 5",
      count: groupsMatchingFilters.filter((g) => g.pieces.some((p) => p.gearTier === 5))
        .length,
      active: "bg-yellow-900/50 text-yellow-300",
    },
    {
      mode: "legacy",
      label: "Legacy",
      count: groupsMatchingFilters.filter((g) => g.pieces.some((p) => p.isLegacy)).length,
      active: "bg-gray-700/80 text-gray-300",
    },
    {
      mode: "exotics",
      label: "Exotics",
      count: groupsMatchingFilters.filter((g) => g.isExoticGroup).length,
      active: "bg-yellow-900/50 text-yellow-300",
    },
    {
      mode: "dupeRolls",
      label: "Duplicate Class Item Rolls",
      count: duplicateRollGroups.length,
      active: "bg-yellow-900/50 text-yellow-300",
    },
  ];

  const clearFilters = () => {
    setSearchQuery("");
    setClassFilter("all");
    setSlotFilter("all");
    setArchetypeFilter("all");
    setTierFilter("all");
    setArmorSetFilter("all");
    setFilter("all");
  };

  return (
    <>
      {/* Stats — follow the current filtered view */}
      <div className="mb-8">
        <StatsBar
          mode="armor"
          armor={armor}
          visiblePieces={visiblePieces}
          visibleDuplicateGroupCount={
            filteredGroups.filter((g) => g.pieces.length >= 2).length
          }
        />
      </div>

      {/* Search & Filter Bar */}
      <div className="mb-6 space-y-3">
        <div className="flex flex-col sm:flex-row gap-3">
          {/* Search field */}
          <div className="relative flex-1">
            <svg
              viewBox="0 0 24 24"
              className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z"
              />
            </svg>
            <input
              type="text"
              placeholder="Search armor, archetypes, sets, or exotic perks..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-10 pr-4 py-2 bg-gray-900 border border-gray-800 rounded-lg text-sm text-gray-200 placeholder-gray-600 focus:outline-none focus:border-gray-600 focus:ring-1 focus:ring-gray-600 transition-colors"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery("")}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-300"
              >
                <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            )}
          </div>

          {/* Class dropdown */}
          <select
            value={classFilter}
            onChange={(e) => setClassFilter(e.target.value)}
            className="px-3 py-2 bg-gray-900 border border-gray-800 rounded-lg text-sm text-gray-200 focus:outline-none focus:border-gray-600 focus:ring-1 focus:ring-gray-600 transition-colors cursor-pointer"
          >
            <option value="all">All Classes</option>
            {Object.entries(CLASS_NAMES).map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </select>

          {/* Slot dropdown */}
          <select
            value={slotFilter}
            onChange={(e) => setSlotFilter(e.target.value)}
            className="px-3 py-2 bg-gray-900 border border-gray-800 rounded-lg text-sm text-gray-200 focus:outline-none focus:border-gray-600 focus:ring-1 focus:ring-gray-600 transition-colors cursor-pointer"
          >
            <option value="all">All Slots</option>
            {SLOT_OPTIONS.map((slot) => (
              <option key={slot} value={slot}>
                {ARMOR_SLOT_LABELS[slot]}
              </option>
            ))}
          </select>

          {/* Archetype dropdown */}
          <select
            value={archetypeFilter}
            onChange={(e) => setArchetypeFilter(e.target.value)}
            className="px-3 py-2 bg-gray-900 border border-gray-800 rounded-lg text-sm text-gray-200 focus:outline-none focus:border-gray-600 focus:ring-1 focus:ring-gray-600 transition-colors cursor-pointer"
          >
            <option value="all">All Archetypes</option>
            {archetypeOptions.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
            <option value="Unknown">Unknown</option>
          </select>

          {/* Armor set dropdown */}
          {setOptions.length > 0 && (
            <select
              value={armorSetFilter}
              onChange={(e) => setArmorSetFilter(e.target.value)}
              className="px-3 py-2 bg-gray-900 border border-gray-800 rounded-lg text-sm text-gray-200 focus:outline-none focus:border-gray-600 focus:ring-1 focus:ring-gray-600 transition-colors cursor-pointer"
            >
              <option value="all">All Sets</option>
              {setOptions.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
              <option value="none">No Set</option>
            </select>
          )}

          {/* Gear tier dropdown */}
          <select
            value={tierFilter}
            onChange={(e) => setTierFilter(e.target.value)}
            className="px-3 py-2 bg-gray-900 border border-gray-800 rounded-lg text-sm text-gray-200 focus:outline-none focus:border-gray-600 focus:ring-1 focus:ring-gray-600 transition-colors cursor-pointer"
          >
            <option value="all">All Tiers</option>
            {[5, 4, 3, 2, 1].map((t) => (
              <option key={t} value={String(t)}>
                Tier {t}
              </option>
            ))}
            <option value="legacy">Legacy</option>
          </select>

          {/* All armor toggle */}
          <button
            onClick={() => setShowAllArmor(!showAllArmor)}
            className={`px-3 py-2 rounded-lg text-sm font-medium transition-colors border whitespace-nowrap ${
              showAllArmor
                ? "bg-blue-900/50 border-blue-700 text-blue-300"
                : "bg-gray-900 border-gray-800 text-gray-400 hover:text-gray-200"
            }`}
          >
            {showAllArmor ? "All Armor" : "Duplicates Only"}
          </button>
        </div>

        {/* Status filter tabs */}
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            {filterTabs.map((tab) => (
              <button
                key={tab.mode}
                onClick={() => setFilter(tab.mode)}
                className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                  filter === tab.mode ? tab.active : "text-gray-500 hover:text-gray-300"
                }`}
              >
                {tab.label} ({tab.count})
              </button>
            ))}
          </div>

          {hasActiveFilters && (
            <span className="text-xs text-gray-500">
              {filteredGroups.length} result{filteredGroups.length !== 1 ? "s" : ""}
            </span>
          )}
        </div>
      </div>

      {/* DIM tagging export for whatever is currently in view */}
      <DimTagPanel
        items={visiblePieces}
        scopeLabel={showAllArmor ? "all armor" : "duplicate groups"}
        itemNoun="armor piece"
        isDemo={isDemo}
      />

      {/* Armor Groups */}
      {filteredGroups.length > 0 ? (
        <div className="space-y-6">
          {filteredGroups.map((group) => (
            <ArmorGroupCard key={group.groupKey} group={group} />
          ))}
        </div>
      ) : (
        <div className="text-center py-16">
          <p className="text-gray-500">
            {hasActiveFilters
              ? "No armor matches these filters."
              : filter === "dupeRolls"
                ? "No exotic class items share a perk combo — nothing to clear out."
                : filter === "all"
                ? showAllArmor
                  ? "No armor found in your vault!"
                  : "No duplicate armor found in your vault!"
                : "No armor matches this filter."}
          </p>
          {(hasActiveFilters || filter !== "all") && (
            <button
              onClick={clearFilters}
              className="mt-3 text-sm text-gray-400 hover:text-gray-200 underline"
            >
              Clear all filters
            </button>
          )}
        </div>
      )}

      {/* Junk Summary — follows the current view */}
      {visibleJunkCount > 0 && (
        <div className="mt-8 bg-red-950/20 border border-red-900/30 rounded-xl p-6 text-center">
          <p className="text-red-400 font-semibold text-lg">
            {visibleJunkCount} armor piece{visibleJunkCount !== 1 ? "s" : ""}{" "}
            {hasActiveFilters || !showAllArmor ? "in view " : ""}safe to dismantle
          </p>
          <p className="text-sm text-gray-500 mt-1">
            Legacy pieces, rolls strictly worse than armor you already own, and
            low tiers with a higher-tier replacement of the same archetype. The
            best piece of each archetype is always kept, the best piece of every
            armor set per slot is kept so its set bonus stays runnable, and
            exotics are never bulk-junked.
          </p>
        </div>
      )}
    </>
  );
}
