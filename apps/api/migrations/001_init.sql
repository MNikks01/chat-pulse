CREATE TABLE api_keys (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL,
  key_hash    char(64) NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz
);

-- One brand per API key. wa_phone_number_id is the WhatsApp Business number surveys are sent from.
CREATE TABLE brands (
  api_key_id          bigint PRIMARY KEY REFERENCES api_keys(id),
  name                text NOT NULL,
  wa_phone_number_id  text UNIQUE,
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- template_name and template_language name a template Meta has approved, with the customer's name as {{1}} and the
-- order as {{2}}. question is its text, kept so the console can show the conversation.
CREATE TABLE surveys (
  id                 bigserial PRIMARY KEY,
  api_key_id         bigint NOT NULL REFERENCES api_keys(id),
  name               text NOT NULL,
  metric             text NOT NULL CHECK (metric IN ('csat', 'nps')),
  language           text NOT NULL CHECK (language IN ('en', 'hi', 'hinglish')),
  template_name      text NOT NULL,
  template_language  text NOT NULL,
  question           text NOT NULL,
  ask_happy          text NOT NULL,
  ask_unhappy        text NOT NULL,
  thanks             text NOT NULL,
  themes             text[] NOT NULL,
  -- A customer is not asked again, by any survey of the brand, until this many days have passed.
  cooldown_days      int NOT NULL CHECK (cooldown_days >= 0),
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (api_key_id, name)
);

-- wa_user_id is WhatsApp's business-scoped id: people with a username can write without their number in the webhook.
CREATE TABLE customers (
  id               bigserial PRIMARY KEY,
  api_key_id       bigint NOT NULL REFERENCES api_keys(id),
  phone            text NOT NULL,
  wa_user_id       text,
  name             text,
  last_invited_at  timestamptz,
  opted_out_at     timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (api_key_id, phone),
  UNIQUE (api_key_id, wa_user_id)
);

-- One customer asked about one order. rating is the score's side (positive, neutral, negative); sentiment is what
-- the comment says. The two can disagree, and the console lists those.
CREATE TABLE responses (
  id                bigserial PRIMARY KEY,
  api_key_id        bigint NOT NULL REFERENCES api_keys(id),
  survey_id         bigint NOT NULL REFERENCES surveys(id),
  customer_id       bigint NOT NULL REFERENCES customers(id),
  ref               text NOT NULL,
  state             text NOT NULL DEFAULT 'invited' CHECK (state IN ('invited', 'rated', 'commented')),
  score             smallint,
  rating            text CHECK (rating IN ('positive', 'neutral', 'negative')),
  comment           text,
  -- Goes up with each added message, so an analysis of an older comment cannot overwrite a newer one.
  comment_rev       int NOT NULL DEFAULT 0,
  sentiment         text CHECK (sentiment IN ('positive', 'neutral', 'negative')),
  themes            text[] NOT NULL DEFAULT '{}',
  gist              text,
  analysed_by       text CHECK (analysed_by IN ('claude', 'rules', 'person')),
  analyse_after     timestamptz,
  analyse_attempts  int NOT NULL DEFAULT 0,
  invited_at        timestamptz NOT NULL DEFAULT now(),
  answered_at       timestamptz,
  UNIQUE (survey_id, customer_id, ref)
);
CREATE INDEX responses_owner_idx ON responses (api_key_id, id DESC);
CREATE INDEX responses_report_idx ON responses (survey_id, invited_at);
CREATE INDEX responses_customer_idx ON responses (customer_id, invited_at DESC);
CREATE INDEX responses_analyse_idx ON responses (analyse_after) WHERE analyse_after IS NOT NULL;

-- Every message a customer sent, unique on WhatsApp's id so redeliveries are dropped. Text is kept only when it
-- belongs to a survey.
CREATE TABLE inbound (
  id             bigserial PRIMARY KEY,
  api_key_id     bigint NOT NULL REFERENCES api_keys(id),
  wa_message_id  text NOT NULL,
  response_id    bigint REFERENCES responses(id),
  text           text,
  received_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (api_key_id, wa_message_id)
);
CREATE INDEX inbound_response_idx ON inbound (response_id, id);

-- Outbound messages, written in the same transaction as the change they report and sent by the worker.
-- unconfirmed: the send timed out, so it may or may not have gone. It is never resent; a status webhook settles it.
CREATE TABLE outbox (
  id            bigserial PRIMARY KEY,
  api_key_id    bigint NOT NULL REFERENCES api_keys(id),
  customer_id   bigint NOT NULL REFERENCES customers(id),
  response_id   bigint REFERENCES responses(id),
  kind          text NOT NULL CHECK (kind IN ('invite', 'text')),
  body          text NOT NULL,
  status        text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'sending', 'unconfirmed', 'sent', 'delivered', 'read', 'skipped', 'cancelled', 'failed')),
  attempts      int NOT NULL DEFAULT 0,
  run_after     timestamptz NOT NULL DEFAULT now(),
  locked_until  timestamptz,
  provider_id   text,
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX outbox_due_idx ON outbox (run_after) WHERE status = 'queued';
CREATE INDEX outbox_sending_idx ON outbox (locked_until) WHERE status = 'sending';
CREATE UNIQUE INDEX outbox_invite_idx ON outbox (response_id) WHERE kind = 'invite';
CREATE INDEX outbox_response_idx ON outbox (response_id, id);
CREATE INDEX outbox_customer_idx ON outbox (customer_id) WHERE status = 'queued';
