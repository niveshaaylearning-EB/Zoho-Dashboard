from app.services import amfi_import


def _xlsx(rows):
    import io

    import pandas as pd
    buf = io.BytesIO()
    pd.DataFrame(rows).to_excel(buf, index=False)
    return buf.getvalue()


def test_individuals_with_same_name_stay_separate(db):
    """Different people sharing a common name in one city must not be combined into one record."""
    rows = [{"ARN": f"ARN-99000{i}", "ARN Holder Name": "Sanjay Kumar", "ARN Valid From": "01-Jan-2024",
             "ARN Valid Till": "31-Dec-2030", "PIN": f"40000{i}", "City": "Mumbai"} for i in range(3)]
    rows.append({"ARN": "ARN-990009", "ARN Holder Name": "Samename Wealth Advisors Pvt Ltd", "ARN Valid From": "01-Jan-2024",
                 "ARN Valid Till": "31-Dec-2030", "PIN": "400001", "City": "Mumbai"})
    rows.append({"ARN": "ARN-990010", "ARN Holder Name": "Samename Wealth Advisors Pvt Ltd", "ARN Valid From": "01-Jan-2024",
                 "ARN Valid Till": "31-Dec-2030", "PIN": "400002", "City": "Mumbai"})
    s = amfi_import.import_amfi_file(db, _xlsx(rows), "same_name.xlsx", user_id=None)
    db.commit()
    assert s["registrations_created"] == 5
    # three individuals -> three records; the firm's two ARNs -> one record
    assert s["prospects_created"] == 4 and s["prospects_matched"] == 1
