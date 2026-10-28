export async function withCommittedFixture({ create, exercise, cleanup, assertClean }) {
  let primaryError;
  let result;
  try {
    await create();
    result = await exercise();
  } catch (error) {
    primaryError = error;
  }

  let cleanupError;
  try {
    await cleanup();
    await assertClean();
  } catch (error) {
    cleanupError = error;
  }

  if (primaryError && cleanupError)
    throw new AggregateError(
      [primaryError, cleanupError],
      'Committed test fixture failed and cleanup also failed.',
      { cause: primaryError },
    );
  if (primaryError) throw primaryError;
  if (cleanupError) throw cleanupError;
  return result;
}
