import { ProfileResponse, bungieIconUrl } from "./bungie-api";
import { isArmor, isLegendaryOrExotic, getArmorSlot } from "./manifest";
import { collectItems, getItemLocation } from "./analyzer";
import {
  ArmorAnalysis,
  ArmorArchetype,
  ArmorGroup,
  ArmorPiece,
  ArmorSetBonus,
  ARCHETYPE_STATS,
  ARMOR_SLOT_LABELS,
  ARMOR_STAT_ORDER,
  CLASS_NAMES,
  DimTag,
  DIM_TAGS,
  ItemLocation,
  ManifestItemDefinition,
  PerkInfo,
  TIER_EXOTIC,
  WeaponStat,
} from "./types";

const ARCHETYPE_NAMES = Object.keys(ARCHETYPE_STATS);

/**
 * Find the Armor 3.0 archetype from the intrinsic socket plug. Any plug whose
 * item type says "archetype" names the archetype directly — including ones
 * added after this app's known list — so new seasons don't produce "Unknown".
 * Falls back to inferring from the stat distribution (primary > secondary
 * ordering against known archetype pairs) when the plug isn't recognizable.
 */
function detectArchetype(
  socketPlugHashes: number[],
  stats: WeaponStat[],
  itemDefs: Map<number, ManifestItemDefinition>
): { archetype: ArmorArchetype; fromSocket: boolean } {
  for (const plugHash of socketPlugHashes) {
    const plugDef = itemDefs.get(plugHash);
    const plugName = plugDef?.displayProperties?.name?.trim();
    if (!plugName) continue;
    if (plugDef?.itemTypeDisplayName?.toLowerCase().includes("archetype")) {
      // The plug's own name is the archetype (strip a trailing " Archetype")
      return {
        archetype: plugName.replace(/\s+archetype$/i, ""),
        fromSocket: true,
      };
    }
    const match = ARCHETYPE_NAMES.find((a) => plugName === a);
    if (match) {
      return { archetype: match, fromSocket: true };
    }
  }

  // Fallback: match the top-two stats against an archetype's primary/secondary pair
  const sorted = [...stats].sort((a, b) => b.value - a.value);
  if (sorted.length >= 2 && sorted[0].value >= 20 && sorted[0].value > sorted[1].value) {
    for (const name of ARCHETYPE_NAMES) {
      const [primary, secondary] = ARCHETYPE_STATS[name];
      if (sorted[0].statHash === primary && sorted[1].statHash === secondary) {
        return { archetype: name, fromSocket: false };
      }
    }
  }

  return { archetype: "Unknown", fromSocket: false };
}

/** Derive a gear tier from the stat total when the API doesn't provide one. */
function deriveGearTier(statTotal: number): number {
  if (statTotal >= 75) return 5;
  if (statTotal >= 70) return 4;
  if (statTotal >= 64) return 3;
  if (statTotal >= 58) return 2;
  return 1;
}

/**
 * Armor stat points added by socketed mods (stat mods, tuning mods, artifice
 * mods). The profile's stat component reports stats with mods applied, which
 * made modded pieces look like better rolls than they are — comparisons use
 * base stats (live stats minus these contributions) instead.
 *
 * Mod plugs are recognized by their item type display name ("… Armor Mod",
 * "… Tuning Mod"); archetype intrinsics ("… Archetype") and exotic intrinsics
 * never match, so a piece's inherent stat spread is left intact.
 */
function modStatContribution(
  socketPlugHashes: number[],
  itemDefs: Map<number, ManifestItemDefinition>
): Map<number, number> {
  const contribution = new Map<number, number>();
  for (const plugHash of socketPlugHashes) {
    const plugDef = itemDefs.get(plugHash);
    if (!plugDef?.investmentStats?.length) continue;
    if (!plugDef.itemTypeDisplayName?.toLowerCase().includes("mod")) continue;
    for (const stat of plugDef.investmentStats) {
      if (stat.isConditionallyActive) continue;
      contribution.set(
        stat.statTypeHash,
        (contribution.get(stat.statTypeHash) ?? 0) + stat.value
      );
    }
  }
  return contribution;
}

/**
 * Exotic class item perks: the rolled pair of exotic intrinsic plugs
 * (e.g. Spirit of the Assassin / Spirit of the Star-Eater).
 */
function extractExoticClassItemPerks(
  socketPlugHashes: number[],
  itemDefs: Map<number, ManifestItemDefinition>
): PerkInfo[] {
  const perks: PerkInfo[] = [];
  for (const plugHash of socketPlugHashes) {
    const plugDef = itemDefs.get(plugHash);
    const name = plugDef?.displayProperties?.name;
    if (!name) continue;
    const displayType = plugDef.itemTypeDisplayName?.toLowerCase() ?? "";
    if (name.startsWith("Spirit of") || displayType.includes("exotic intrinsic")) {
      perks.push({
        perkHash: plugHash,
        name,
        icon: plugDef.displayProperties?.icon || "",
        description: plugDef.displayProperties?.description || "",
        isActive: true,
        isWishlistPerk: false,
      });
    }
  }
  return perks;
}

/** A dominates B: at least as good in every base stat and gear tier, strictly better overall. */
function strictlyDominates(a: ArmorPiece, b: ArmorPiece): boolean {
  if ((a.gearTier ?? 0) < (b.gearTier ?? 0)) return false;
  if (a.baseStatTotal <= b.baseStatTotal) return false;
  for (let i = 0; i < ARMOR_STAT_ORDER.length; i++) {
    if (a.baseStats[i].value < b.baseStats[i].value) return false;
  }
  return true;
}

function rankingScore(piece: ArmorPiece): number {
  return (
    (piece.gearTier ?? 0) * 1000 +
    piece.baseStatTotal * 10 +
    (piece.tertiaryStat?.value ?? 0)
  );
}

function groupLabel(piece: ArmorPiece): string {
  const className = CLASS_NAMES[piece.classType] ?? "";
  const slotLabel = ARMOR_SLOT_LABELS[piece.slot];
  if (piece.isExotic) return piece.name;
  if (piece.isLegacy) return `${className} ${slotLabel} — Legacy`.trim();
  return `${className} ${slotLabel} — ${piece.archetype}`.trim();
}

function assessLegendaryGroup(pieces: ArmorPiece[]): void {
  // 1. Legacy pieces are junk-leaning
  for (const piece of pieces) {
    if (piece.isLegacy) {
      if (piece.location === "equipped") {
        piece.verdict = "review";
        piece.reasons.push("Legacy armor (pre-Armor 3.0), but currently equipped");
      } else {
        piece.verdict = "junk";
        piece.reasons.push("Legacy armor (pre-Armor 3.0)");
      }
    }
  }

  const modern = pieces.filter((p) => !p.isLegacy);

  // 2. Strict domination within the group
  const dominated = new Set<string>();
  for (const b of modern) {
    for (const a of modern) {
      if (a === b) continue;
      if (strictlyDominates(a, b)) {
        dominated.add(b.itemInstanceId);
        b.verdict = "junk";
        b.reasons.push(`Strictly worse than another ${groupLabel(b)}`);
        break;
      }
    }
  }

  // 3. Tier/stat rules for the survivors
  const survivors = modern.filter((p) => !dominated.has(p.itemInstanceId));
  const bestScore = Math.max(...survivors.map((p) => p.score), 0);

  for (const piece of survivors) {
    const tier = piece.gearTier ?? 0;
    const tertiary = piece.tertiaryStat;

    if (tier >= 5) {
      piece.verdict = "keep";
      piece.reasons.push("Tier 5 — max stats with tuning slot");
    } else if (tier === 4) {
      if ((tertiary?.value ?? 0) >= 13) {
        piece.verdict = "keep";
        piece.reasons.push(
          `Tier 4 with strong tertiary (${tertiary!.name} ${tertiary!.value})`
        );
      } else {
        piece.verdict = "review";
        piece.reasons.push(
          tertiary
            ? `Tier 4, weak tertiary (${tertiary.name} ${tertiary.value})`
            : "Tier 4, unclear tertiary stat"
        );
      }
    } else if (tier === 3) {
      if (piece.score === bestScore) {
        piece.verdict = "keep";
        piece.reasons.push("Best of this archetype you own (Tier 3)");
      } else {
        piece.verdict = "review";
        piece.reasons.push("Tier 3 — worth replacing with a higher-tier drop");
      }
    } else {
      // Low tier (T1-T2): junk only when a higher-tier replacement for this
      // archetype actually exists; otherwise it's the best you have, so review
      const higherTierExists = survivors.some(
        (p) => p !== piece && (p.gearTier ?? 0) > tier
      );
      if (higherTierExists) {
        piece.verdict = "junk";
        piece.reasons.push(
          `Low gear tier (T${tier || "?"}) — you own a higher-tier piece of this archetype`
        );
      } else {
        piece.verdict = "review";
        piece.reasons.push(
          pieces.length === 1
            ? `Low gear tier (T${tier || "?"}), but the only one you own`
            : `Low gear tier (T${tier || "?"}) — no higher-tier replacement yet`
        );
      }
    }
  }

  // Equipped pieces are never junked outright
  for (const piece of pieces) {
    if (piece.location === "equipped" && piece.verdict === "junk") {
      piece.verdict = "review";
    }
    if (piece.location === "equipped" && !piece.reasons.includes("Currently equipped")) {
      piece.reasons.push("Currently equipped");
    }
  }

  // 4. Every group keeps at least one piece
  if (pieces.length > 0 && !pieces.some((p) => p.verdict === "keep")) {
    const best = [...pieces].sort((a, b) => b.score - a.score)[0];
    if (best.verdict === "junk") {
      best.verdict = "keep";
      best.reasons.push("Best copy owned");
    }
  }
}

/** Order-independent identity of an exotic class item's rolled perk pair. */
function exoticPerkComboKey(piece: ArmorPiece): string | null {
  if ((piece.exoticPerks?.length ?? 0) < 2) return null;
  return piece
    .exoticPerks!.map((p) => p.perkHash)
    .sort((a, b) => a - b)
    .join("|");
}

/**
 * Exotic class item copies that share a perk combo with another copy, as one
 * group per duplicated combo. Empty for anything that isn't an exotic class
 * item or has no repeated combo.
 */
export function duplicatePerkComboGroups(group: ArmorGroup): ArmorGroup[] {
  if (!group.isExoticGroup || group.slot !== "classItem") return [];

  const byCombo = new Map<string, ArmorPiece[]>();
  for (const piece of group.pieces) {
    const key = exoticPerkComboKey(piece);
    if (!key) continue;
    const list = byCombo.get(key) ?? [];
    list.push(piece);
    byCombo.set(key, list);
  }

  const result: ArmorGroup[] = [];
  for (const [key, pieces] of byCombo) {
    if (pieces.length < 2) continue;
    const ids = new Set(pieces.map((p) => p.itemInstanceId));
    result.push({
      ...group,
      groupKey: `${group.groupKey}|combo|${key}`,
      label: `${group.label} — ${pieces[0].exoticPerks!.map((p) => p.name).join(" + ")}`,
      pieces,
      keepRecommendations: group.keepRecommendations.filter((id) => ids.has(id)),
      junkRecommendations: group.junkRecommendations.filter((id) => ids.has(id)),
    });
  }
  return result;
}

function assessExoticGroup(pieces: ArmorPiece[]): void {
  const isClassItemGroup = pieces[0].slot === "classItem";

  if (isClassItemGroup && pieces.some((p) => (p.exoticPerks?.length ?? 0) >= 2)) {
    // Exotic class items: keep the best copy of each unique perk combo
    const byCombo = new Map<string, ArmorPiece[]>();
    for (const piece of pieces) {
      const key = exoticPerkComboKey(piece);
      if (!key) {
        piece.verdict = "review";
        piece.reasons.push("Could not read exotic perk roll — compare manually");
        continue;
      }
      const list = byCombo.get(key) ?? [];
      list.push(piece);
      byCombo.set(key, list);
    }

    for (const combo of byCombo.values()) {
      combo.sort((a, b) => b.score - a.score);
      combo[0].verdict = "keep";
      combo[0].reasons.push(
        `Unique perk combo: ${combo[0].exoticPerks!.map((p) => p.name).join(" + ")}`
      );
      for (const dupe of combo.slice(1)) {
        dupe.verdict = "junk";
        dupe.reasons.push("Duplicate perk combo — better copy kept");
      }
    }
  } else {
    // Regular exotics: keep the best roll of each distinct exotic
    const sorted = [...pieces].sort((a, b) => b.score - a.score);
    const best = sorted[0];
    best.verdict = "keep";
    best.reasons.push("Best roll of this exotic");

    for (const piece of sorted.slice(1)) {
      // Junk an exotic copy only when it's clearly behind — a near-tie is a
      // judgement call, not a dismantle recommendation
      const clearlyWorse =
        piece.baseStatTotal <= best.baseStatTotal - 10 &&
        (piece.gearTier ?? 0) <= (best.gearTier ?? 0);
      if (clearlyWorse) {
        piece.verdict = "junk";
        piece.reasons.push(
          `Lower-stat duplicate (${piece.baseStatTotal} vs ${best.baseStatTotal} base total)`
        );
      } else {
        piece.verdict = "review";
        piece.reasons.push("Similar roll to your best copy — compare manually");
      }
    }
  }

  // Exotics: equipped copies are always keeps, and legacy is informational only
  for (const piece of pieces) {
    if (piece.location === "equipped") {
      if (piece.verdict !== "keep") {
        piece.verdict = "keep";
      }
      if (!piece.reasons.includes("Currently equipped")) {
        piece.reasons.push("Currently equipped");
      }
    }
    if (piece.isLegacy && !piece.reasons.some((r) => r.startsWith("Legacy"))) {
      piece.reasons.push("Legacy exotic — stats predate Armor 3.0");
    }
  }
}

export function analyzeArmor(
  profileData: ProfileResponse,
  itemDefs: Map<number, ManifestItemDefinition>,
  setDefs: Map<number, ArmorSetBonus> = new Map()
): ArmorAnalysis {
  const allItems = collectItems(profileData);
  const pieces: ArmorPiece[] = [];

  for (const { item, characterId, isEquipped } of allItems) {
    if (!item.itemInstanceId) continue;

    const itemDef = itemDefs.get(item.itemHash);
    if (!itemDef) continue;
    if (!isArmor(itemDef)) continue;
    if (!isLegendaryOrExotic(itemDef)) continue;

    const slot = getArmorSlot(itemDef);
    if (!slot) continue;

    const isExotic = itemDef.inventory?.tierType === TIER_EXOTIC;

    const instanceData = profileData.itemComponents?.instances?.data?.[item.itemInstanceId];
    const powerLevel = instanceData?.primaryStat?.value || 0;

    // All 6 Armor 3.0 stats, zero-filled so pieces stay comparable
    const statData = profileData.itemComponents?.stats?.data?.[item.itemInstanceId];
    const stats: WeaponStat[] = ARMOR_STAT_ORDER.map((statInfo) => ({
      statHash: statInfo.hash,
      name: statInfo.name,
      value: statData?.stats?.[String(statInfo.hash)]?.value ?? 0,
    }));
    const statTotal = stats.reduce((sum, s) => sum + s.value, 0);

    const socketData = profileData.itemComponents?.sockets?.data?.[item.itemInstanceId];
    const socketPlugHashes = (socketData?.sockets ?? [])
      .map((s) => s.plugHash)
      .filter((h): h is number => Boolean(h));

    // Base stats: live stats minus socketed mod contributions, so comparisons
    // judge the roll rather than whatever mods happen to be slotted
    const modContribution = modStatContribution(socketPlugHashes, itemDefs);
    const baseStats: WeaponStat[] = stats.map((stat) => ({
      ...stat,
      value: stat.value - (modContribution.get(stat.statHash) ?? 0),
    }));
    const baseStatTotal = baseStats.reduce((sum, s) => sum + s.value, 0);

    const { archetype, fromSocket } = detectArchetype(
      socketPlugHashes,
      baseStats,
      itemDefs
    );

    // Gear tier: API value when present, else derived from the base stat total
    const apiTier = instanceData?.gearTier;
    let gearTier: number | null = null;
    let gearTierSource: ArmorPiece["gearTierSource"] = null;
    if (typeof apiTier === "number" && apiTier >= 1 && apiTier <= 5) {
      gearTier = apiTier;
      gearTierSource = "api";
    } else if (archetype !== "Unknown") {
      gearTier = deriveGearTier(baseStatTotal);
      gearTierSource = "derived";
    }

    // Legacy: no gear tier from the API and no Armor 3.0 archetype intrinsic
    const isLegacy = gearTierSource !== "api" && !(archetype !== "Unknown" && fromSocket);

    // Tertiary: highest base stat outside the archetype's primary/secondary
    // pair. For an archetype newer than ARCHETYPE_STATS, the pair is taken to
    // be the piece's own top-two base stats.
    let tertiaryStat: WeaponStat | undefined;
    if (archetype !== "Unknown") {
      const sortedBase = [...baseStats].sort((a, b) => b.value - a.value);
      const pair: [number, number] =
        ARCHETYPE_STATS[archetype] ??
        [sortedBase[0].statHash, sortedBase[1].statHash];
      const [primary, secondary] = pair;
      tertiaryStat = sortedBase
        .filter((s) => s.statHash !== primary && s.statHash !== secondary)
        .sort((a, b) => b.value - a.value)[0];
    }

    const exoticPerks =
      isExotic && slot === "classItem"
        ? extractExoticClassItemPerks(socketPlugHashes, itemDefs).map((p) => ({
            ...p,
            icon: p.icon ? bungieIconUrl(p.icon) : "",
          }))
        : undefined;

    // Armor 3.0 set membership (legendaries only; exotics have no set)
    const setHash = itemDef.equippingBlock?.equipableItemSetHash;
    const setBonus = setHash !== undefined ? setDefs.get(setHash) : undefined;

    const location: ItemLocation = isEquipped
      ? "equipped"
      : getItemLocation(item, characterId);

    const piece: ArmorPiece = {
      itemInstanceId: item.itemInstanceId,
      itemHash: item.itemHash,
      name: itemDef.displayProperties?.name || "Unknown Armor",
      icon: bungieIconUrl(itemDef.displayProperties?.icon || ""),
      watermark: itemDef.iconWatermark ? bungieIconUrl(itemDef.iconWatermark) : undefined,
      tierName: itemDef.inventory?.tierTypeName || "Unknown",
      isExotic,
      classType: itemDef.classType,
      slot,
      powerLevel,
      stats,
      statTotal,
      baseStats,
      baseStatTotal,
      gearTier: isLegacy && !isExotic ? null : gearTier,
      gearTierSource,
      archetype,
      tertiaryStat,
      isLegacy,
      exoticPerks: exoticPerks && exoticPerks.length > 0 ? exoticPerks : undefined,
      setBonus,
      verdict: "review",
      reasons: [],
      suggestedTag: "archive",
      score: 0,
      location,
      characterId,
    };
    piece.score = rankingScore(piece);
    pieces.push(piece);
  }

  // Group: exotics per itemHash; legendaries per class|slot|archetype (legacy separately)
  const grouped = new Map<string, ArmorPiece[]>();
  for (const piece of pieces) {
    const key = piece.isExotic
      ? `exotic|${piece.itemHash}`
      : piece.isLegacy
        ? `${piece.classType}|${piece.slot}|legacy`
        : `${piece.classType}|${piece.slot}|${piece.archetype}`;
    const list = grouped.get(key) ?? [];
    list.push(piece);
    grouped.set(key, list);
  }

  const allArmorGroups: ArmorGroup[] = [];
  const duplicateGroups: ArmorGroup[] = [];

  // Pass 1: verdicts within each comparison group
  for (const groupPieces of grouped.values()) {
    if (groupPieces[0].isExotic) {
      assessExoticGroup(groupPieces);
    } else {
      assessLegendaryGroup(groupPieces);
    }
  }

  // Pass 2: set bonuses give a piece value beyond its own roll. The best piece
  // per (set, class, slot) is never junked, so every set bonus stays runnable
  // even when a different set's roll beats it in the archetype comparison.
  const bestOfSetSlot = new Map<string, ArmorPiece>();
  for (const piece of pieces) {
    if (!piece.setBonus || piece.isExotic) continue;
    const key = `${piece.setBonus.setHash}|${piece.classType}|${piece.slot}`;
    const current = bestOfSetSlot.get(key);
    if (!current || piece.score > current.score) bestOfSetSlot.set(key, piece);
  }
  for (const piece of bestOfSetSlot.values()) {
    if (piece.verdict === "junk") {
      piece.verdict = "keep";
      piece.reasons.push(
        `Best ${piece.setBonus!.name} ${ARMOR_SLOT_LABELS[piece.slot].toLowerCase()} you own — keeps the set bonus available`
      );
    }
  }

  // Pass 3: build the display groups from the final verdicts
  for (const [groupKey, groupPieces] of grouped) {
    const verdictOrder: Record<ArmorPiece["verdict"], number> = {
      keep: 0,
      review: 1,
      junk: 2,
    };
    groupPieces.sort((a, b) => {
      if (verdictOrder[a.verdict] !== verdictOrder[b.verdict]) {
        return verdictOrder[a.verdict] - verdictOrder[b.verdict];
      }
      return b.score - a.score;
    });

    const best = groupPieces[0];
    const group: ArmorGroup = {
      groupKey,
      label: groupLabel(best),
      icon: best.icon,
      classType: best.classType,
      slot: best.slot,
      archetype: best.archetype,
      isExoticGroup: best.isExotic,
      pieces: groupPieces,
      keepRecommendations: groupPieces
        .filter((p) => p.verdict === "keep")
        .map((p) => p.itemInstanceId),
      junkRecommendations: groupPieces
        .filter((p) => p.verdict === "junk")
        .map((p) => p.itemInstanceId),
    };

    allArmorGroups.push(group);
    if (groupPieces.length >= 2) {
      duplicateGroups.push(group);
    }
  }

  // Most junkable groups first; all-groups list alphabetical
  duplicateGroups.sort(
    (a, b) => b.junkRecommendations.length - a.junkRecommendations.length
  );
  allArmorGroups.sort((a, b) => a.label.localeCompare(b.label));

  // Map verdicts onto DIM's tag vocabulary, mirroring the weapon pass:
  // review -> "archive" (worth a manual look). Kept Tier 5s and exotics are
  // the armor equivalent of god rolls, so they get "favorite".
  const tagCounts = Object.fromEntries(DIM_TAGS.map((t) => [t, 0])) as Record<
    DimTag,
    number
  >;
  for (const piece of pieces) {
    if (piece.verdict === "keep") {
      piece.suggestedTag =
        piece.gearTier === 5 || piece.isExotic ? "favorite" : "keep";
    } else if (piece.verdict === "junk") {
      piece.suggestedTag = "junk";
    } else {
      piece.suggestedTag = "archive";
    }
    tagCounts[piece.suggestedTag] += 1;
  }

  return {
    totalArmor: pieces.length,
    duplicateGroups,
    allArmorGroups,
    keepCount: pieces.filter((p) => p.verdict === "keep").length,
    junkCount: pieces.filter((p) => p.verdict === "junk").length,
    reviewCount: pieces.filter((p) => p.verdict === "review").length,
    tier5Count: pieces.filter((p) => p.gearTier === 5).length,
    exoticCount: pieces.filter((p) => p.isExotic).length,
    legacyCount: pieces.filter((p) => p.isLegacy).length,
    tagCounts,
  };
}
