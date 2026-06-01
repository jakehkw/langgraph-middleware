import type { AnyNodeSpec } from './types';

/**
 * Filters the graph's node registry to only include the specified node names.
 *
 * If no names are provided, the entire node registry is returned as-is.
 * This is used internally by `catch()` and `observe()` to optionally scope
 * their effects to a subset of nodes.
 *
 * @param names - Specific node names to select, or an empty array for all nodes
 * @param nodes - The full node registry from `StateGraph.nodes`
 * @returns A filtered copy of the node registry
 * @internal
 */
export function getNodes(
  names: string[],
  nodes: Record<string, AnyNodeSpec>,
): Record<string, AnyNodeSpec> {
  if (!names || names.length === 0) {
    return nodes;
  }

  const targetNames = new Set(names);
  const result: Record<string, AnyNodeSpec> = {};

  for (const key of Object.keys(nodes)) {
    if (targetNames.has(key)) {
      result[key] = nodes[key]!;
    }
  }

  return result;
}
