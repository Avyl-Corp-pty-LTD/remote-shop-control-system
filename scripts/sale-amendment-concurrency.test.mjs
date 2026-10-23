// Sprint 13.0C moves amendment creation behind the canonical sale.correct
// operation. Reuse the REST integration suite so this regression exercises
// operation binding, expectedRevision serialization, and independent-sale
// progress through the production command rather than direct ledger inserts.
import './sale-correction-api.test.mjs';
