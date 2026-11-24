from app.services.normalization import (
    find_arns,
    guess_holder_type,
    identity_domain,
    normalize_arn,
    normalize_email,
    normalize_name,
    normalize_phone,
)


def test_normalize_name_strips_legal_suffixes():
    assert normalize_name("Shree Wealth Advisors Pvt. Ltd.") == normalize_name("SHREE WEALTH ADVISORS PRIVATE LIMITED")
    assert normalize_name("A & B Capital LLP") == "a and b capital"


def test_arn_normalization():
    assert normalize_arn("ARN-012345") == "ARN-12345"
    assert normalize_arn("arn 98765") == "ARN-98765"
    assert normalize_arn("98765") == "ARN-98765"
    assert normalize_arn("98765.0") == "ARN-98765"
    assert normalize_arn("EUIN-E12345") is None
    assert normalize_arn("") is None


def test_find_arns_in_text():
    text = "We are AMFI registered Mutual Fund Distributor (ARN-123456). Also ARN No. 7890 and arn: 123456."
    assert find_arns(text) == ["ARN-123456", "ARN-7890"]


def test_phone_normalization_indian_numbers():
    assert normalize_phone("098200 12345") == "+919820012345"
    assert normalize_phone("+91-22-2266 1234") == "+912222661234"
    assert normalize_phone("12345") is None


def test_email_normalization():
    assert normalize_email("mailto:Info@Firm.co.in?subject=hi") == "info@firm.co.in"
    assert normalize_email("not-an-email") is None


def test_identity_domain_excludes_directories_and_free_mail():
    assert identity_domain("https://www.shreewealth.co.in/contact") == "shreewealth.co.in"
    assert identity_domain("https://www.justdial.com/Mumbai/abc") is None
    assert identity_domain("https://gmail.com") is None


def test_holder_type_guess():
    assert guess_holder_type("RAMESH KUMAR SHAH") == "individual"
    assert guess_holder_type("ABC WEALTH MANAGEMENT PVT LTD") == "non_individual"


def test_parse_date_iso_is_year_first_and_others_day_first():
    from datetime import date

    from app.services.normalization import parse_date

    assert parse_date("2027-04-01 00:00:00") == date(2027, 4, 1)
    assert parse_date("2027-02-12") == date(2027, 2, 12)
    assert parse_date("01-04-2027") == date(2027, 4, 1)
    assert parse_date("12-Feb-2027") == date(2027, 2, 12)
    assert parse_date("") is None


def test_arn_short_and_overseas_forms():
    assert normalize_arn("37") == "ARN-37"
    assert normalize_arn("OD314519") == "ARN-OD314519"
    assert normalize_arn("ARN-OD314519") == "ARN-OD314519"
    assert normalize_arn("APRN01279") is None


def test_shared_bank_zone_and_placeholder_phones():
    from app.services.normalization import registered_domain

    assert registered_domain("https://www.hdfc.bank.in/") == "hdfc.bank.in"
    assert registered_domain("https://idfcfirst.bank.in") == "idfcfirst.bank.in"
    assert normalize_phone("+91 99999 99999") is None
    assert normalize_phone("9820012345") == "+919820012345"
