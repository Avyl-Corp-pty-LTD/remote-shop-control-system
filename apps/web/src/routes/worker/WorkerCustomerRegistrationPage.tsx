import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, ArrowLeft, CheckCircle2, Search, WifiOff } from 'lucide-react';
import { useAccess } from '../../auth/useAccess';
import { getSupabaseClient } from '../../data/remote/client';
import { registerWorkerCustomer } from '../../features/owner/worker-customer-registration-client';
import { validateSouthAfricanId } from '../../features/owner/sa-id-validation';
import {
  searchWorkerCreditCustomers,
  type WorkerCreditCustomer,
} from '../../features/sales/credit-client';
import { useShopSession } from '../../features/sessions/useShopSession';
import { WorkerShell, type WorkerConnectionState } from './WorkerShell';

type RegistrationStage = 'details' | 'review' | 'lookup' | 'success';
type RegistrationField = 'name' | 'surname' | 'phone' | 'idNumber' | 'identityInspected';
type RegistrationFieldErrors = Partial<Record<RegistrationField, string>>;

function connectionState(startupState: string): WorkerConnectionState {
  if (startupState === 'ONLINE_READY') return 'online';
  if (startupState === 'OFFLINE_READY') return 'offline';
  return 'checking';
}

function normalizedPhone(value: string) {
  return value.replace(/\D/gu, '').replace(/^27/u, '0');
}

function validateRegistration(input: {
  name: string;
  surname: string;
  phone: string;
  idNumber: string;
  identityInspected: boolean;
}): RegistrationFieldErrors {
  const errors: RegistrationFieldErrors = {};
  if (!input.name.trim()) errors.name = 'Enter the customer’s first name.';
  else if (input.name.trim().length > 100)
    errors.name = 'First name must be 100 characters or fewer.';
  if (!input.surname.trim()) errors.surname = 'Enter the customer’s surname.';
  else if (input.surname.trim().length > 100)
    errors.surname = 'Surname must be 100 characters or fewer.';
  const phone = input.phone.replace(/^ +| +$/gu, '');
  if (!phone) errors.phone = 'Enter the customer’s mobile number.';
  else if (!/^(?:0\d{9}|27\d{9}|\+27\d{9})$/u.test(phone))
    errors.phone = 'Enter a South African mobile number in 0XXXXXXXXX or +27XXXXXXXXX format.';
  const idValidation = validateSouthAfricanId(input.idNumber);
  if (!idValidation.valid) errors.idNumber = idValidation.message;
  if (!input.identityInspected)
    errors.identityInspected =
      "Confirm that you physically inspected the customer's ID before continuing.";
  return errors;
}

export default function WorkerCustomerRegistrationPage() {
  const { account, startupState } = useAccess();
  const session = useShopSession({ includeClosed: true });
  const [name, setName] = useState('');
  const [surname, setSurname] = useState('');
  const [phone, setPhone] = useState('');
  const [idNumber, setIdNumber] = useState('');
  const [identityInspected, setIdentityInspected] = useState(false);
  const [duplicateReviewed, setDuplicateReviewed] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<RegistrationFieldErrors>({});
  const [stage, setStage] = useState<RegistrationStage>('details');
  const [search, setSearch] = useState('');
  const [matches, setMatches] = useState<readonly WorkerCreditCustomer[]>([]);
  const [phoneMatches, setPhoneMatches] = useState<readonly WorkerCreditCustomer[]>([]);
  const [searchError, setSearchError] = useState(false);
  const [busy, setBusy] = useState(false);
  const submitLock = useRef(false);
  const [submissionCustomerId, setSubmissionCustomerId] = useState('');
  const [error, setError] = useState('');
  const [duplicateError, setDuplicateError] = useState(false);
  const worker = account?.role === 'worker' ? account : null;
  const shopId = worker?.shopId ?? null;
  const online = startupState === 'ONLINE_READY';
  const candidates = useMemo(
    () =>
      phoneMatches.filter(
        (item) =>
          normalizedPhone(item.phone ?? '') === normalizedPhone(phone) &&
          Boolean(normalizedPhone(phone)),
      ),
    [phone, phoneMatches],
  );
  const idInspectionRequired = error.includes('physically inspected');
  const hasFieldErrors = Object.keys(fieldErrors).length > 0;

  function clearFieldError(field: RegistrationField) {
    setFieldErrors((current) => {
      if (!current[field]) return current;
      const next = { ...current };
      delete next[field];
      return next;
    });
    setError('');
  }

  useEffect(() => {
    if (!shopId || !online || search.trim().length < 2 || stage !== 'lookup') return;
    let live = true;
    const timer = window.setTimeout(() => {
      void searchWorkerCreditCustomers(shopId, search)
        .then((items) => {
          if (live) {
            setMatches(items);
            setSearchError(false);
          }
        })
        .catch(() => {
          if (live) {
            setMatches([]);
            setSearchError(true);
          }
        });
    }, 200);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [online, search, shopId, stage]);

  useEffect(() => {
    if (!shopId || !online || phone.trim().length < 2 || stage !== 'details') return;
    let live = true;
    const timer = window.setTimeout(() => {
      void searchWorkerCreditCustomers(shopId, phone)
        .then((items) => {
          if (live) setPhoneMatches(items);
        })
        .catch(() => {
          if (live) setPhoneMatches([]);
        });
    }, 200);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [online, phone, shopId, stage]);

  function startLookup(initialSearch = '') {
    setSearch(initialSearch);
    setMatches([]);
    setSearchError(false);
    setError('');
    setStage('lookup');
  }

  function review(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setDuplicateError(false);
    if (!worker || !online) {
      setError('Customer registration requires an internet connection.');
      return;
    }
    const validationErrors = validateRegistration({
      name,
      surname,
      phone,
      idNumber,
      identityInspected,
    });
    setFieldErrors(validationErrors);
    const firstError = Object.values(validationErrors)[0];
    if (firstError) {
      setError(firstError);
      return;
    }
    if (candidates.length > 0 && !duplicateReviewed) {
      setError('Customer already registered? Check the possible match before continuing.');
      return;
    }
    setStage('review');
  }

  async function submit() {
    setError('');
    setDuplicateError(false);
    if (!worker || !online || stage !== 'review') {
      setError('Customer registration requires an internet connection.');
      return;
    }
    const validationErrors = validateRegistration({
      name,
      surname,
      phone,
      idNumber,
      identityInspected,
    });
    setFieldErrors(validationErrors);
    const firstError = Object.values(validationErrors)[0];
    if (firstError) {
      setStage('details');
      setError(firstError);
      return;
    }
    const clientState = getSupabaseClient();
    if (clientState.kind !== 'ready') {
      setError('Customer registration requires an internet connection.');
      return;
    }
    if (submitLock.current) return;
    submitLock.current = true;
    setBusy(true);
    try {
      const customerId = submissionCustomerId || crypto.randomUUID();
      if (!submissionCustomerId) setSubmissionCustomerId(customerId);
      const confirmedCustomerId = await registerWorkerCustomer(clientState.client, {
        shopId: worker.shopId,
        customerId,
        name,
        surname,
        phone,
        idNumber,
        identityInspected,
      });
      if (confirmedCustomerId !== customerId) {
        throw new Error(
          'The server did not confirm registration. Your details are still here. Search for this customer before retrying.',
        );
      }
      setIdNumber('');
      setIdentityInspected(false);
      setDuplicateReviewed(false);
      setSubmissionCustomerId('');
      setSearch(`${name} ${surname}`.trim());
      setMatches([]);
      setStage('success');
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Customer could not be registered.';
      setDuplicateError(/already registered/iu.test(message));
      if (/ID number/iu.test(message)) {
        setFieldErrors((current) => ({ ...current, idNumber: message }));
        setStage('details');
      } else if (/physically inspected/iu.test(message)) {
        setFieldErrors((current) => ({
          ...current,
          identityInspected:
            "Confirm that you physically inspected the customer's ID before continuing.",
        }));
        setStage('details');
      }
      setError(message);
    } finally {
      submitLock.current = false;
      setBusy(false);
    }
  }

  function registerAnother() {
    setName('');
    setSurname('');
    setPhone('');
    setIdNumber('');
    setIdentityInspected(false);
    setDuplicateReviewed(false);
    setFieldErrors({});
    setSubmissionCustomerId('');
    setError('');
    setDuplicateError(false);
    setStage('details');
  }

  const title = stage === 'review' ? 'Review and register' : 'Register Customer';

  return (
    <WorkerShell
      shopName={worker?.shopName ?? 'Shop'}
      sessionLabel={session.session?.state === 'active' ? 'Shop open' : 'Shop closed'}
      connection={connectionState(startupState)}
      roleLabel="Worker"
    >
      <div className="worker-customer-registration">
        <header className="worker-sale-heading">
          <Link className="worker-sale-back" to="/worker">
            <ArrowLeft aria-hidden="true" size={19} />
            <span>Home</span>
          </Link>
          <div>
            <p className="worker-eyebrow">CUSTOMERS</p>
            <h1>{title}</h1>
          </div>
        </header>

        <div className="worker-registration-tools">
          {stage !== 'lookup' && stage !== 'success' && (
            <button
              className="worker-registration-text-action"
              type="button"
              onClick={() => startLookup()}
            >
              <Search aria-hidden="true" size={18} /> Find a customer
            </button>
          )}
          {!online && (
            <p className="worker-registration-notice" role="status">
              <WifiOff aria-hidden="true" size={18} /> Customer registration requires an internet
              connection.
            </p>
          )}
        </div>

        {error && (
          <div
            className={`worker-registration-feedback ${duplicateError ? 'is-warning' : 'is-error'}`}
            role="alert"
          >
            <AlertCircle aria-hidden="true" size={21} />
            <div>
              <strong>
                {duplicateError
                  ? 'Customer already registered'
                  : fieldErrors.idNumber
                    ? 'Check South African ID'
                    : idInspectionRequired
                      ? 'ID inspection required'
                      : hasFieldErrors
                        ? 'Check customer details'
                        : 'Registration could not be completed'}
              </strong>
              <p>{error}</p>
              {duplicateError && (
                <button
                  className="worker-registration-text-action"
                  type="button"
                  onClick={() => startLookup(`${name} ${surname}`.trim() || phone)}
                >
                  <Search aria-hidden="true" size={17} /> Find customer
                </button>
              )}
            </div>
          </div>
        )}

        {stage === 'details' && (
          <form className="worker-registration-card" onSubmit={review} noValidate>
            <div className="worker-registration-stage-heading">
              <span className="worker-registration-step">STEP 1 OF 2</span>
              <h2>Customer details</h2>
              <p>
                Enter the customer’s details and check for an existing customer before registering.
              </p>
            </div>

            <div className="worker-registration-fields">
              <label>
                First name <span aria-hidden="true">*</span>
                <input
                  required
                  aria-required="true"
                  autoComplete="given-name"
                  maxLength={100}
                  value={name}
                  aria-invalid={Boolean(fieldErrors.name)}
                  aria-describedby={fieldErrors.name ? 'worker-registration-name-error' : undefined}
                  onChange={(event) => {
                    setName(event.currentTarget.value);
                    clearFieldError('name');
                  }}
                />
                {fieldErrors.name && (
                  <span
                    className="worker-registration-field-error"
                    id="worker-registration-name-error"
                  >
                    {fieldErrors.name}
                  </span>
                )}
              </label>
              <label>
                Surname <span aria-hidden="true">*</span>
                <input
                  required
                  aria-required="true"
                  autoComplete="family-name"
                  maxLength={100}
                  value={surname}
                  aria-invalid={Boolean(fieldErrors.surname)}
                  aria-describedby={
                    fieldErrors.surname ? 'worker-registration-surname-error' : undefined
                  }
                  onChange={(event) => {
                    setSurname(event.currentTarget.value);
                    clearFieldError('surname');
                  }}
                />
                {fieldErrors.surname && (
                  <span
                    className="worker-registration-field-error"
                    id="worker-registration-surname-error"
                  >
                    {fieldErrors.surname}
                  </span>
                )}
              </label>
              <label>
                Mobile number <span aria-hidden="true">*</span>
                <input
                  required
                  aria-required="true"
                  inputMode="tel"
                  autoComplete="tel"
                  value={phone}
                  aria-invalid={Boolean(fieldErrors.phone)}
                  aria-describedby={
                    fieldErrors.phone ? 'worker-registration-phone-error' : undefined
                  }
                  onChange={(event) => {
                    setPhone(event.currentTarget.value);
                    setDuplicateReviewed(false);
                    clearFieldError('phone');
                  }}
                />
                {fieldErrors.phone && (
                  <span
                    className="worker-registration-field-error"
                    id="worker-registration-phone-error"
                  >
                    {fieldErrors.phone}
                  </span>
                )}
              </label>
              <label>
                South African ID number <span aria-hidden="true">*</span>
                <input
                  required
                  aria-required="true"
                  inputMode="numeric"
                  autoComplete="off"
                  value={idNumber}
                  aria-invalid={Boolean(fieldErrors.idNumber)}
                  aria-describedby={
                    fieldErrors.idNumber ? 'worker-registration-id-number-error' : undefined
                  }
                  onChange={(event) => {
                    setIdNumber(event.currentTarget.value);
                    clearFieldError('idNumber');
                  }}
                />
                {fieldErrors.idNumber && (
                  <span
                    className="worker-registration-field-error"
                    id="worker-registration-id-number-error"
                  >
                    {fieldErrors.idNumber}
                  </span>
                )}
              </label>
            </div>

            <div className="worker-registration-privacy">
              <p>
                Your ID is checked securely for duplicate registration. It is not saved in this
                browser or shown in activity history.
              </p>
            </div>

            <div
              className={`worker-registration-checkbox ${!identityInspected && error.includes('physically inspected') ? 'has-error' : ''}`}
            >
              <input
                id="worker-registration-id-inspected"
                type="checkbox"
                checked={identityInspected}
                aria-invalid={!identityInspected}
                aria-describedby={!identityInspected ? 'worker-registration-id-help' : undefined}
                onChange={(event) => {
                  setIdentityInspected(event.currentTarget.checked);
                  clearFieldError('identityInspected');
                }}
              />
              <label htmlFor="worker-registration-id-inspected">
                I physically inspected the customer’s ID
              </label>
            </div>
            {!identityInspected && (
              <p className="worker-registration-field-error" id="worker-registration-id-help">
                {fieldErrors.identityInspected ??
                  "Confirm that you physically inspected the customer's ID before continuing."}
              </p>
            )}

            {candidates.length > 0 && (
              <div className="worker-registration-duplicate-hint" role="status">
                <AlertCircle aria-hidden="true" size={20} />
                <div>
                  <strong>Possible existing customer</strong>
                  <p>
                    {candidates.map((item) => `${item.name} ${item.surname}`).join(', ')} has a
                    matching phone number.
                  </p>
                  <label className="worker-registration-confirm-different">
                    <input
                      type="checkbox"
                      checked={duplicateReviewed}
                      onChange={(event) => setDuplicateReviewed(event.currentTarget.checked)}
                    />
                    I checked the match and this is a different person
                  </label>
                </div>
              </div>
            )}

            <div className="worker-registration-credit-note">
              <strong>Credit is not enabled</strong>
              <span>Registration does not approve credit. Spendable credit starts at R0.</span>
            </div>

            <button
              className="worker-button worker-registration-primary"
              type="submit"
              disabled={busy || !online || !worker}
            >
              Review customer
            </button>
          </form>
        )}

        {stage === 'review' && (
          <section
            className="worker-registration-card worker-registration-review"
            aria-label="Review customer registration"
          >
            <div className="worker-registration-stage-heading">
              <span className="worker-registration-step">STEP 2 OF 2</span>
              <h2>Review customer</h2>
              <p>Check the details before sending this registration securely.</p>
            </div>
            <dl className="worker-registration-summary">
              <div>
                <dt>Customer name</dt>
                <dd>
                  {name.trim()} {surname.trim()}
                </dd>
              </div>
              <div>
                <dt>Mobile number</dt>
                <dd>{phone.trim()}</dd>
              </div>
              <div>
                <dt>ID inspection</dt>
                <dd>
                  <CheckCircle2 aria-hidden="true" size={18} /> Physically inspected
                </dd>
              </div>
              <div>
                <dt>Credit status</dt>
                <dd>Credit disabled</dd>
              </div>
              <div>
                <dt>Spendable credit</dt>
                <dd>R0</dd>
              </div>
            </dl>
            <div className="worker-registration-review-actions">
              <button
                className="worker-button worker-button-secondary"
                type="button"
                disabled={busy}
                onClick={() => {
                  setError('');
                  setStage('details');
                }}
              >
                Edit details
              </button>
              <button
                className="worker-button worker-registration-primary"
                type="button"
                disabled={busy || !online || !worker || !identityInspected}
                onClick={() => void submit()}
              >
                {busy ? 'Registering…' : 'Confirm and register'}
              </button>
            </div>
            {busy && (
              <p className="worker-registration-pending" role="status">
                Registration is being confirmed. Keep this page open.
              </p>
            )}
          </section>
        )}

        {stage === 'lookup' && (
          <section
            className="worker-registration-card worker-registration-lookup"
            aria-labelledby="worker-customer-search-title"
          >
            <div className="worker-registration-stage-heading">
              <span className="worker-registration-step">CUSTOMER LOOKUP</span>
              <h2 id="worker-customer-search-title">Find a customer</h2>
              <p>Search by name or mobile number. Matching customers stay within this shop.</p>
            </div>
            <label>
              Search name or mobile number
              <input
                autoFocus
                type="search"
                value={search}
                onChange={(event) => setSearch(event.currentTarget.value)}
                placeholder="Enter at least two characters"
              />
            </label>
            {searchError && (
              <div className="worker-registration-feedback is-error" role="alert">
                <AlertCircle aria-hidden="true" size={20} />
                <div>
                  <strong>Search unavailable</strong>
                  <p>Customer search is unavailable. Connect and try again.</p>
                </div>
              </div>
            )}
            {!online && (
              <p className="worker-registration-notice" role="status">
                Customer search requires an internet connection.
              </p>
            )}
            {online && search.trim().length >= 2 && matches.length === 0 && !searchError && (
              <p role="status">No matching customers found.</p>
            )}
            {matches.length > 0 && (
              <ul className="worker-registration-results">
                {matches.map((item) => (
                  <li key={item.customerId}>
                    <strong>
                      {item.name} {item.surname}
                    </strong>
                    {item.phone ? <span>{item.phone}</span> : null}
                  </li>
                ))}
              </ul>
            )}
            <button
              className="worker-button worker-button-secondary"
              type="button"
              onClick={() => setStage('details')}
            >
              Back to registration
            </button>
          </section>
        )}

        {stage === 'success' && (
          <section
            className="worker-registration-card worker-registration-success"
            aria-labelledby="worker-registration-success-title"
            role="status"
          >
            <CheckCircle2 aria-hidden="true" size={38} />
            <span className="worker-registration-step">REGISTRATION CONFIRMED</span>
            <h2 id="worker-registration-success-title">Customer registered</h2>
            <p>Credit not enabled. Spendable credit: R0.</p>
            <div className="worker-registration-review-actions">
              <button
                className="worker-button worker-registration-primary"
                type="button"
                onClick={() => startLookup(search)}
              >
                Find customer
              </button>
              <button
                className="worker-button worker-button-secondary"
                type="button"
                onClick={registerAnother}
              >
                Register another customer
              </button>
              <Link className="worker-button worker-button-secondary" to="/worker">
                Return home
              </Link>
            </div>
          </section>
        )}
      </div>
    </WorkerShell>
  );
}
