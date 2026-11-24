BEGIN;

CREATE TABLE alembic_version (
    version_num VARCHAR(32) NOT NULL, 
    CONSTRAINT alembic_version_pkc PRIMARY KEY (version_num)
);

-- Running upgrade  -> 0001

CREATE TABLE api_usage (
    id SERIAL NOT NULL, 
    provider VARCHAR(40) NOT NULL, 
    day DATE NOT NULL, 
    requests INTEGER NOT NULL, 
    cost_usd FLOAT NOT NULL, 
    PRIMARY KEY (id), 
    CONSTRAINT uq_usage_provider_day UNIQUE (provider, day)
);

CREATE TABLE cities (
    id SERIAL NOT NULL, 
    name VARCHAR(120) NOT NULL, 
    state VARCHAR(120) NOT NULL, 
    target_leads INTEGER NOT NULL, 
    aliases JSONB NOT NULL, 
    is_active BOOLEAN NOT NULL, 
    sort_order INTEGER NOT NULL, 
    created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    UNIQUE (name)
);

CREATE TABLE data_sources (
    id SERIAL NOT NULL, 
    key VARCHAR(40) NOT NULL, 
    name VARCHAR(200) NOT NULL, 
    kind VARCHAR(40) NOT NULL, 
    terms_url VARCHAR(500), 
    is_enabled BOOLEAN NOT NULL, 
    requires_credentials BOOLEAN NOT NULL, 
    compliance_notes TEXT, 
    created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    UNIQUE (key)
);

CREATE TABLE users (
    id SERIAL NOT NULL, 
    email VARCHAR(255) NOT NULL, 
    full_name VARCHAR(200) NOT NULL, 
    password_hash VARCHAR(200) NOT NULL, 
    role VARCHAR(20) NOT NULL, 
    is_active BOOLEAN NOT NULL, 
    last_login_at TIMESTAMP WITH TIME ZONE, 
    created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    UNIQUE (email)
);

CREATE TABLE app_settings (
    key VARCHAR(80) NOT NULL, 
    value JSONB NOT NULL, 
    updated_by_id INTEGER, 
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (key), 
    FOREIGN KEY(updated_by_id) REFERENCES users (id)
);

CREATE TABLE audit_logs (
    id SERIAL NOT NULL, 
    user_id INTEGER, 
    action VARCHAR(60) NOT NULL, 
    entity_type VARCHAR(40), 
    entity_id VARCHAR(60), 
    details JSONB NOT NULL, 
    ip_address VARCHAR(64), 
    created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE INDEX ix_audit_logs_action ON audit_logs (action);

CREATE INDEX ix_audit_logs_created_at ON audit_logs (created_at);

CREATE INDEX ix_audit_logs_user_id ON audit_logs (user_id);

CREATE TABLE discovery_jobs (
    id SERIAL NOT NULL, 
    job_type VARCHAR(40) NOT NULL, 
    status VARCHAR(20) NOT NULL, 
    params JSONB NOT NULL, 
    total_units INTEGER NOT NULL, 
    completed_units INTEGER NOT NULL, 
    records_found INTEGER NOT NULL, 
    records_created INTEGER NOT NULL, 
    records_updated INTEGER NOT NULL, 
    duplicates_found INTEGER NOT NULL, 
    errors_count INTEGER NOT NULL, 
    api_calls INTEGER NOT NULL, 
    estimated_cost_usd FLOAT NOT NULL, 
    checkpoint JSONB NOT NULL, 
    message TEXT, 
    created_by_id INTEGER, 
    created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    started_at TIMESTAMP WITH TIME ZONE, 
    finished_at TIMESTAMP WITH TIME ZONE, 
    heartbeat_at TIMESTAMP WITH TIME ZONE, 
    PRIMARY KEY (id), 
    CONSTRAINT ck_job_units CHECK (completed_units >= 0 AND total_units >= 0), 
    FOREIGN KEY(created_by_id) REFERENCES users (id)
);

CREATE INDEX ix_discovery_jobs_job_type ON discovery_jobs (job_type);

CREATE INDEX ix_discovery_jobs_status ON discovery_jobs (status);

CREATE TABLE export_jobs (
    id SERIAL NOT NULL, 
    user_id INTEGER, 
    export_type VARCHAR(40) NOT NULL, 
    file_format VARCHAR(10) NOT NULL, 
    filters JSONB NOT NULL, 
    row_count INTEGER NOT NULL, 
    file_path VARCHAR(500), 
    status VARCHAR(20) NOT NULL, 
    created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE suppression_records (
    id SERIAL NOT NULL, 
    kind VARCHAR(20) NOT NULL, 
    value VARCHAR(300) NOT NULL, 
    reason TEXT NOT NULL, 
    source VARCHAR(100), 
    created_by_id INTEGER, 
    created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    CONSTRAINT ck_suppression_kind CHECK (kind IN ('email','phone','domain','organization','arn')), 
    FOREIGN KEY(created_by_id) REFERENCES users (id), 
    CONSTRAINT uq_suppression_kind_value UNIQUE (kind, value)
);

CREATE TABLE job_events (
    id SERIAL NOT NULL, 
    job_id INTEGER NOT NULL, 
    level VARCHAR(10) NOT NULL, 
    source VARCHAR(40), 
    message TEXT NOT NULL, 
    created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    FOREIGN KEY(job_id) REFERENCES discovery_jobs (id) ON DELETE CASCADE
);

CREATE INDEX ix_job_events_job_id ON job_events (job_id);

CREATE TABLE organizations (
    id SERIAL NOT NULL, 
    prospect_code VARCHAR(20), 
    name VARCHAR(300) NOT NULL, 
    normalized_name VARCHAR(300) NOT NULL, 
    website VARCHAR(500), 
    domain VARCHAR(255), 
    city_id INTEGER, 
    city_name VARCHAR(120), 
    state VARCHAR(120), 
    category VARCHAR(80), 
    categories JSONB NOT NULL, 
    business_model VARCHAR(300), 
    activity_status VARCHAR(30) NOT NULL, 
    relevance VARCHAR(20), 
    relevance_reason TEXT, 
    classification_method VARCHAR(20), 
    classified_at TIMESTAMP WITH TIME ZONE, 
    arn_status VARCHAR(40) NOT NULL, 
    identity_status VARCHAR(30) NOT NULL, 
    contact_status VARCHAR(40) NOT NULL, 
    outreach_basis VARCHAR(60) NOT NULL, 
    last_verified_at TIMESTAMP WITH TIME ZONE, 
    review_status VARCHAR(30) NOT NULL, 
    review_reasons JSONB NOT NULL, 
    review_notes TEXT, 
    lead_score INTEGER, 
    lead_priority VARCHAR(30), 
    pipeline_status VARCHAR(40) NOT NULL, 
    assigned_rm_id INTEGER, 
    last_contacted_at TIMESTAMP WITH TIME ZONE, 
    next_follow_up_at TIMESTAMP WITH TIME ZONE, 
    remarks TEXT, 
    do_not_contact BOOLEAN NOT NULL, 
    merged_into_id INTEGER, 
    first_job_id INTEGER, 
    primary_source VARCHAR(40), 
    created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    CONSTRAINT ck_org_lead_score CHECK (lead_score IS NULL OR (lead_score BETWEEN 0 AND 100)), 
    CONSTRAINT ck_org_not_self_merged CHECK (merged_into_id IS NULL OR merged_into_id <> id), 
    FOREIGN KEY(assigned_rm_id) REFERENCES users (id), 
    FOREIGN KEY(city_id) REFERENCES cities (id), 
    FOREIGN KEY(first_job_id) REFERENCES discovery_jobs (id), 
    FOREIGN KEY(merged_into_id) REFERENCES organizations (id), 
    UNIQUE (prospect_code)
);

CREATE INDEX ix_org_name_city ON organizations (normalized_name, city_id);

CREATE INDEX ix_organizations_arn_status ON organizations (arn_status);

CREATE INDEX ix_organizations_assigned_rm_id ON organizations (assigned_rm_id);

CREATE INDEX ix_organizations_category ON organizations (category);

CREATE INDEX ix_organizations_city_id ON organizations (city_id);

CREATE INDEX ix_organizations_contact_status ON organizations (contact_status);

CREATE INDEX ix_organizations_domain ON organizations (domain);

CREATE INDEX ix_organizations_lead_priority ON organizations (lead_priority);

CREATE INDEX ix_organizations_lead_score ON organizations (lead_score);

CREATE INDEX ix_organizations_merged_into_id ON organizations (merged_into_id);

CREATE INDEX ix_organizations_next_follow_up_at ON organizations (next_follow_up_at);

CREATE INDEX ix_organizations_normalized_name ON organizations (normalized_name);

CREATE INDEX ix_organizations_pipeline_status ON organizations (pipeline_status);

CREATE INDEX ix_organizations_primary_source ON organizations (primary_source);

CREATE INDEX ix_organizations_review_status ON organizations (review_status);

CREATE TABLE business_contacts (
    id SERIAL NOT NULL, 
    organization_id INTEGER NOT NULL, 
    contact_type VARCHAR(10) NOT NULL, 
    value VARCHAR(300) NOT NULL, 
    normalized_value VARCHAR(300) NOT NULL, 
    person_name VARCHAR(200), 
    designation VARCHAR(200), 
    is_public BOOLEAN NOT NULL, 
    data_subject VARCHAR(30) NOT NULL, 
    verification_status VARCHAR(40) NOT NULL, 
    verification_detail JSONB NOT NULL, 
    verified_at TIMESTAMP WITH TIME ZONE, 
    source_key VARCHAR(40), 
    source_url VARCHAR(1000), 
    expires_at TIMESTAMP WITH TIME ZONE, 
    created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    CONSTRAINT ck_contact_type CHECK (contact_type IN ('phone','email','person')), 
    FOREIGN KEY(organization_id) REFERENCES organizations (id) ON DELETE CASCADE, 
    CONSTRAINT uq_contact_per_org UNIQUE (organization_id, contact_type, normalized_value)
);

CREATE INDEX ix_business_contacts_expires_at ON business_contacts (expires_at);

CREATE INDEX ix_business_contacts_normalized_value ON business_contacts (normalized_value);

CREATE INDEX ix_business_contacts_organization_id ON business_contacts (organization_id);

CREATE TABLE business_locations (
    id SERIAL NOT NULL, 
    organization_id INTEGER NOT NULL, 
    address TEXT, 
    normalized_address TEXT, 
    city VARCHAR(120), 
    state VARCHAR(120), 
    pincode VARCHAR(10), 
    google_place_id VARCHAR(300), 
    maps_url VARCHAR(500), 
    business_status VARCHAR(40), 
    is_primary BOOLEAN NOT NULL, 
    places_content_expires_at TIMESTAMP WITH TIME ZONE, 
    created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    FOREIGN KEY(organization_id) REFERENCES organizations (id) ON DELETE CASCADE, 
    UNIQUE (google_place_id)
);

CREATE INDEX ix_business_locations_organization_id ON business_locations (organization_id);

CREATE INDEX ix_business_locations_places_content_expires_at ON business_locations (places_content_expires_at);

CREATE TABLE distributor_registrations (
    id SERIAL NOT NULL, 
    organization_id INTEGER, 
    arn VARCHAR(20) NOT NULL, 
    registered_name VARCHAR(300) NOT NULL, 
    normalized_name VARCHAR(300) NOT NULL, 
    holder_type VARCHAR(20) NOT NULL, 
    arn_status VARCHAR(40) NOT NULL, 
    valid_from DATE, 
    valid_till DATE, 
    kyd_compliant VARCHAR(10), 
    euin VARCHAR(30), 
    address TEXT, 
    city VARCHAR(120), 
    state VARCHAR(120), 
    pincode VARCHAR(10), 
    verification_source VARCHAR(300), 
    verification_evidence TEXT, 
    last_verified_at TIMESTAMP WITH TIME ZONE, 
    suspended_reason TEXT, 
    created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    FOREIGN KEY(organization_id) REFERENCES organizations (id) ON DELETE SET NULL, 
    UNIQUE (arn)
);

CREATE INDEX ix_distributor_registrations_arn_status ON distributor_registrations (arn_status);

CREATE INDEX ix_distributor_registrations_city ON distributor_registrations (city);

CREATE INDEX ix_distributor_registrations_normalized_name ON distributor_registrations (normalized_name);

CREATE INDEX ix_distributor_registrations_organization_id ON distributor_registrations (organization_id);

CREATE TABLE duplicate_candidates (
    id SERIAL NOT NULL, 
    org_a_id INTEGER NOT NULL, 
    org_b_id INTEGER NOT NULL, 
    score FLOAT NOT NULL, 
    reasons JSONB NOT NULL, 
    status VARCHAR(20) NOT NULL, 
    resolved_by_id INTEGER, 
    resolved_at TIMESTAMP WITH TIME ZONE, 
    created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    CONSTRAINT ck_duplicate_ordered_pair CHECK (org_a_id < org_b_id), 
    FOREIGN KEY(org_a_id) REFERENCES organizations (id) ON DELETE CASCADE, 
    FOREIGN KEY(org_b_id) REFERENCES organizations (id) ON DELETE CASCADE, 
    FOREIGN KEY(resolved_by_id) REFERENCES users (id), 
    CONSTRAINT uq_duplicate_pair UNIQUE (org_a_id, org_b_id)
);

CREATE INDEX ix_duplicate_candidates_org_a_id ON duplicate_candidates (org_a_id);

CREATE INDEX ix_duplicate_candidates_org_b_id ON duplicate_candidates (org_b_id);

CREATE INDEX ix_duplicate_candidates_status ON duplicate_candidates (status);

CREATE TABLE lead_scores (
    id SERIAL NOT NULL, 
    organization_id INTEGER NOT NULL, 
    total INTEGER NOT NULL, 
    products_score INTEGER NOT NULL, 
    identity_score INTEGER NOT NULL, 
    contact_score INTEGER NOT NULL, 
    activity_score INTEGER NOT NULL, 
    fit_score INTEGER NOT NULL, 
    rationale JSONB NOT NULL, 
    is_current BOOLEAN NOT NULL, 
    override_score INTEGER, 
    override_reason TEXT, 
    overridden_by_id INTEGER, 
    overridden_at TIMESTAMP WITH TIME ZONE, 
    computed_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    CONSTRAINT ck_score_override CHECK (override_score IS NULL OR override_score BETWEEN 0 AND 100), 
    CONSTRAINT ck_score_total CHECK (total BETWEEN 0 AND 100), 
    FOREIGN KEY(organization_id) REFERENCES organizations (id) ON DELETE CASCADE, 
    FOREIGN KEY(overridden_by_id) REFERENCES users (id)
);

CREATE INDEX ix_lead_scores_organization_id ON lead_scores (organization_id);

CREATE TABLE product_specializations (
    id SERIAL NOT NULL, 
    organization_id INTEGER NOT NULL, 
    product VARCHAR(60) NOT NULL, 
    confidence FLOAT NOT NULL, 
    evidence TEXT, 
    source_url VARCHAR(1000), 
    method VARCHAR(20) NOT NULL, 
    created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    FOREIGN KEY(organization_id) REFERENCES organizations (id) ON DELETE CASCADE, 
    CONSTRAINT uq_product_per_org UNIQUE (organization_id, product)
);

CREATE INDEX ix_product_specializations_organization_id ON product_specializations (organization_id);

CREATE TABLE rm_assignments (
    id SERIAL NOT NULL, 
    organization_id INTEGER NOT NULL, 
    rm_user_id INTEGER NOT NULL, 
    assigned_by_id INTEGER, 
    assigned_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    unassigned_at TIMESTAMP WITH TIME ZONE, 
    is_active BOOLEAN NOT NULL, 
    PRIMARY KEY (id), 
    FOREIGN KEY(assigned_by_id) REFERENCES users (id), 
    FOREIGN KEY(organization_id) REFERENCES organizations (id) ON DELETE CASCADE, 
    FOREIGN KEY(rm_user_id) REFERENCES users (id)
);

CREATE INDEX ix_rm_assignments_organization_id ON rm_assignments (organization_id);

CREATE INDEX ix_rm_assignments_rm_user_id ON rm_assignments (rm_user_id);

CREATE TABLE sales_activities (
    id SERIAL NOT NULL, 
    organization_id INTEGER NOT NULL, 
    user_id INTEGER, 
    activity_type VARCHAR(30) NOT NULL, 
    from_status VARCHAR(40), 
    to_status VARCHAR(40), 
    note TEXT, 
    follow_up_at TIMESTAMP WITH TIME ZONE, 
    created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    FOREIGN KEY(organization_id) REFERENCES organizations (id) ON DELETE CASCADE, 
    FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE INDEX ix_sales_activities_organization_id ON sales_activities (organization_id);

CREATE TABLE verification_history (
    id SERIAL NOT NULL, 
    organization_id INTEGER, 
    entity_type VARCHAR(30) NOT NULL, 
    entity_id INTEGER, 
    kind VARCHAR(30) NOT NULL, 
    status VARCHAR(40) NOT NULL, 
    previous_status VARCHAR(40), 
    method VARCHAR(60) NOT NULL, 
    evidence TEXT, 
    source_url VARCHAR(1000), 
    verified_by_id INTEGER, 
    verified_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    FOREIGN KEY(organization_id) REFERENCES organizations (id) ON DELETE CASCADE, 
    FOREIGN KEY(verified_by_id) REFERENCES users (id)
);

CREATE INDEX ix_verification_history_organization_id ON verification_history (organization_id);

CREATE TABLE source_evidence (
    id SERIAL NOT NULL, 
    organization_id INTEGER, 
    registration_id INTEGER, 
    source_key VARCHAR(40) NOT NULL, 
    source_url VARCHAR(1000), 
    field_name VARCHAR(60) NOT NULL, 
    field_value TEXT, 
    excerpt TEXT, 
    captured_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    expires_at TIMESTAMP WITH TIME ZONE, 
    job_id INTEGER, 
    merged_from_org_id INTEGER, 
    PRIMARY KEY (id), 
    FOREIGN KEY(job_id) REFERENCES discovery_jobs (id) ON DELETE SET NULL, 
    FOREIGN KEY(organization_id) REFERENCES organizations (id) ON DELETE CASCADE, 
    FOREIGN KEY(registration_id) REFERENCES distributor_registrations (id) ON DELETE CASCADE
);

CREATE INDEX ix_source_evidence_expires_at ON source_evidence (expires_at);

CREATE INDEX ix_source_evidence_organization_id ON source_evidence (organization_id);

CREATE INDEX ix_source_evidence_registration_id ON source_evidence (registration_id);

CREATE INDEX ix_source_evidence_source_key ON source_evidence (source_key);

INSERT INTO alembic_version (version_num) VALUES ('0001') RETURNING alembic_version.version_num;

COMMIT;

