import re

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import City

DEFAULT_CITIES = [
    ("Mumbai and Navi Mumbai", "Maharashtra", 1100, [
        "Mumbai", "Navi Mumbai", "Thane", "Andheri", "Bandra", "Borivali", "Goregaon", "Malad", "Powai", "Lower Parel",
        "Nariman Point", "Fort", "BKC", "Bandra Kurla Complex", "Dadar", "Ghatkopar", "Mulund", "Vashi", "Belapur",
        "Kharghar", "Airoli", "Panvel", "Chembur", "Worli", "Kandivali", "Vile Parle", "Santacruz", "Mira Road", "Bhayandar",
    ]),
    ("Delhi NCR", "Delhi", 1000, [
        "Delhi", "New Delhi", "Gurugram", "Gurgaon", "Noida", "Greater Noida", "Ghaziabad", "Faridabad",
        "Connaught Place", "Nehru Place", "Rajouri Garden", "Janakpuri", "Dwarka", "Pitampura", "Rohini", "Saket",
        "Lajpat Nagar", "Karol Bagh", "Preet Vihar", "Laxmi Nagar",
    ]),
    ("Bengaluru", "Karnataka", 700, [
        "Bengaluru", "Bangalore", "Koramangala", "Indiranagar", "Jayanagar", "Whitefield", "HSR Layout", "MG Road",
        "Malleshwaram", "Rajajinagar", "Basavanagudi", "JP Nagar", "Electronic City", "Hebbal", "Yelahanka", "Marathahalli",
    ]),
    ("Pune", "Maharashtra", 550, [
        "Pune", "Pimpri", "Chinchwad", "Pimpri-Chinchwad", "Hinjewadi", "Kothrud", "Baner", "Aundh", "Shivajinagar",
        "Deccan", "Camp", "Viman Nagar", "Kalyani Nagar", "Hadapsar", "Wakad", "Kharadi",
    ]),
    ("Hyderabad", "Telangana", 500, [
        "Hyderabad", "Secunderabad", "Banjara Hills", "Jubilee Hills", "Gachibowli", "HITEC City", "Madhapur",
        "Begumpet", "Somajiguda", "Ameerpet", "Kukatpally", "Kondapur", "Abids", "Himayatnagar",
    ]),
    ("Chennai", "Tamil Nadu", 450, [
        "Chennai", "T Nagar", "T. Nagar", "Anna Nagar", "Adyar", "Nungambakkam", "Mylapore", "Velachery",
        "Egmore", "Guindy", "Teynampet", "Alwarpet", "Porur", "Tambaram", "OMR",
    ]),
    ("Kolkata", "West Bengal", 400, [
        "Kolkata", "Calcutta", "Salt Lake", "Bidhannagar", "New Town", "Park Street", "Ballygunge", "Dalhousie",
        "BBD Bagh", "Howrah", "Gariahat", "Alipore", "Behala",
    ]),
    ("Ahmedabad", "Gujarat", 300, [
        "Ahmedabad", "Gandhinagar", "Navrangpura", "Satellite", "Prahlad Nagar", "SG Highway", "Bodakdev",
        "Vastrapur", "Ashram Road", "CG Road", "Maninagar", "Paldi",
    ]),
]


def seed_default_cities(db: Session) -> None:
    if db.scalar(select(City.id).limit(1)) is not None:
        return
    for i, (name, state, target, aliases) in enumerate(DEFAULT_CITIES):
        db.add(City(name=name, state=state, target_leads=target, aliases=aliases, sort_order=i))
    db.flush()


def match_city(db: Session, *texts: str | None) -> City | None:
    """Find the configured metro whose name/aliases appear in any of the given strings (address, city)."""
    if not " ".join(t for t in texts if t):
        return None
    return match_city_in(list(db.scalars(select(City).where(City.is_active.is_(True)).order_by(City.id))), *texts)


def match_city_in(cities: list[City], *texts: str | None) -> City | None:
    """match_city over an already-loaded list of the active cities (imports load it once)."""
    hay = " ".join(t for t in texts if t).lower()
    if not hay:
        return None
    best: tuple[int, City] | None = None
    for city in cities:
        for alias in [city.name, *(city.aliases or [])]:
            if re.search(r"\b" + re.escape(alias.lower()) + r"\b", hay):
                # Prefer the longest alias match (e.g. "Navi Mumbai" over "Mumbai").
                if best is None or len(alias) > best[0]:
                    best = (len(alias), city)
    if best:
        return best[1]
    # Fallback: India Post PIN code prefixes for the default metros (addresses that name only a locality).
    for pin in re.findall(r"(?<!\d)([1-9]\d{2})\s?(\d{3})(?!\d)", hay):
        code = "".join(pin)
        for city_name, prefixes in PIN_PREFIXES.items():
            if code.startswith(prefixes):
                city = next((c for c in cities if c.name == city_name), None)
                if city:
                    return city
    return None


PIN_PREFIXES: dict[str, tuple[str, ...]] = {
    "Mumbai and Navi Mumbai": ("400", "4012", "4102"),
    "Delhi NCR": ("110", "1210", "1220", "2010", "2013"),
    "Bengaluru": ("560",),
    "Pune": ("411", "4120", "4121"),
    "Hyderabad": ("500",),
    "Chennai": ("600",),
    "Kolkata": ("700", "7111"),
    "Ahmedabad": ("380", "3820", "3824"),
}
