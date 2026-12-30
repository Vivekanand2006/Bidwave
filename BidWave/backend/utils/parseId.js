// A database id must be plain digits and fit in a PostgreSQL integer.
// parseInt("1e999") gives 1 and parseInt("99999999999") overflows the column,
// so both would slip through a naive check.
module.exports = function parseId(value) {
  if (typeof value === "number") value = String(value);
  if (typeof value !== "string" || !/^\d{1,9}$/.test(value)) return null;
  const n = Number(value);
  return n > 0 ? n : null;
};
