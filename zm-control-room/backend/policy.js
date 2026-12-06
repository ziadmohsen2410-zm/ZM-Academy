export const SUPPORTED_GRANT_KINDS = ["features", "providers", "connectors", "agents"];

function cleanList(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 100) throw new TypeError("scope lists must be arrays of at most 100 items");
  const result = [...new Set(value.map((item) => String(item).trim()))];
  if (result.some((item) => !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,99}$/.test(item))) {
    throw new TypeError("scope contains an invalid catalog identifier");
  }
  return result;
}

export function normalizeGrantScope(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("scope must be an object");
  const scope = {
    allFeatures: input.allFeatures === true,
    features: cleanList(input.features),
    providers: cleanList(input.providers),
    connectors: cleanList(input.connectors),
    agents: cleanList(input.agents),
  };
  if (!scope.allFeatures && !SUPPORTED_GRANT_KINDS.some((kind) => scope[kind].length)) {
    throw new TypeError("grant scope must contain at least one entitlement");
  }
  if (scope.allFeatures && SUPPORTED_GRANT_KINDS.some((kind) => scope[kind].length)) {
    throw new TypeError("allFeatures cannot be combined with explicit scopes");
  }
  return scope;
}

export function isEntitlementAllowed(key, options = {}) {
  const { isOwner = false, grants = [], emergencyDisabled = [], hardDenied = [] } = options;
  if (hardDenied.includes(key) || emergencyDisabled.includes(key)) return false;
  if (isOwner) return true;
  return grants.some((grant) => {
    if (grant.revokedAt || grant.expired || grant.notStarted) return false;
    const scope = grant.scope || {};
    return scope.allFeatures === true || (scope.features || []).includes(key);
  });
}

export function resolveEntitlements({ isOwner = false, grants = [], catalogFeatures = [], emergencyDisabled = [], hardDenied = [] } = {}) {
  const features = {};
  for (const key of catalogFeatures) {
    features[key] = isEntitlementAllowed(key, { isOwner, grants, emergencyDisabled, hardDenied });
  }
  return {
    accessMode: isOwner ? "owner_full_access" : grants.length ? "complimentary_grant" : "free",
    isOwner,
    features,
    zmProductLimits: { unlimited: isOwner },
    externalConstraints: {
      upstreamProviderQuotasApply: true,
      providerTermsApply: true,
      realThirdPartyCostsMayApply: true,
      infrastructureCapacityApplies: true,
    },
  };
}
