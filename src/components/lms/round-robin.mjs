// Keep selection order and assign each selected lead exactly once.
export function roundRobinAssignments(leadIds, counsellorIds) {
  const people = [...new Set(counsellorIds)];
  if (!people.length) return [];
  const groups = people.map(id => ({ id, leadIds: [] }));
  [...new Set(leadIds)].forEach((id, index) => groups[index % groups.length].leadIds.push(id));
  return groups;
}
