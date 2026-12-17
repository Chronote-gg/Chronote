import { MultiSelect, Stack, Text } from "@mantine/core";

export type ReaderRole = { id: string; name: string };

export function hasMissingRole(ids: string[], roles: ReaderRole[] | undefined) {
  if (!ids.length) return false;
  const available = new Set(roles?.map((role) => role.id));
  return ids.some((id) => !available.has(id));
}

export function roleNames(ids: string[], roles: ReaderRole[] | undefined) {
  const names = new Map(roles?.map((row) => [row.id, row.name]));
  return ids
    .map(
      (id) =>
        names.get(id) ?? (roles ? "Unavailable role" : "Role unavailable"),
    )
    .join(", ");
}

type Props = {
  label: string;
  roles?: ReaderRole[];
  value: string[];
  disabled?: boolean;
  onChange: (ids: string[]) => void;
};

function roleChoices(roles: ReaderRole[], ids: string[]) {
  const known = new Map(roles.map((role) => [role.id, role.name]));
  const counts = new Map<string, number>();
  for (const { name } of roles) counts.set(name, (counts.get(name) ?? 0) + 1);
  const choices = roles.map(({ name, id }) => ({
    value: id,
    label: counts.get(name) === 1 ? name : name + " (" + id + ")",
  }));
  for (const id of ids)
    if (!known.has(id))
      choices.push({ value: id, label: "Unavailable role (" + id + ")" });
  return choices;
}

export function AccessRolePicker({
  label,
  roles,
  value,
  disabled,
  onChange,
}: Props) {
  return (
    <Stack gap={4}>
      <MultiSelect
        label={label}
        data={roleChoices(roles ?? [], value)}
        value={value}
        onChange={onChange}
        placeholder={value.length ? undefined : "Choose one or more roles"}
        searchable
        clearable
        maxValues={250}
        disabled={disabled || !roles}
        comboboxProps={{ withinPortal: false }}
        nothingFoundMessage="No matching roles"
        clearButtonProps={{ "aria-label": "Clear " + label.toLowerCase() }}
      />
      {!roles ? (
        <Text c="dimmed" size="sm">
          Discord roles are unavailable. Try again before adding roles.
        </Text>
      ) : hasMissingRole(value, roles) ? (
        <Text role="alert" size="sm" c="orange">
          Remove unavailable roles before saving. A new role with the same name
          does not inherit access.
        </Text>
      ) : (
        <Text size="xs" c="dimmed">
          Any selected role qualifies. Check which roles members can give
          themselves.
        </Text>
      )}
    </Stack>
  );
}
