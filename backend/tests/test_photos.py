"""Cover photos: who may reach the bucket, and which photos a Book has."""

from uuid import uuid4

import psycopg
import pytest

from tests import pg
from tests.test_db_schema import as_role
from tests.test_save import books, results, row, save

REFUSED = psycopg.errors.InsufficientPrivilege


def path(item):
    return f"{pg.OWNER}/{item['receipt']}.jpg"


def photos(client):
    return {b["title"]: b["photos"] for b in client.get("/api/books").json()["items"]}


def test_storage_policies(admin, db_url):
    bucket = admin.execute(
        "select public, file_size_limit, allowed_mime_types from storage.buckets"
        " where id = 'covers'"
    )
    assert bucket.fetchone() == (False, 600 * 1024, ["image/jpeg"])
    admin.execute("insert into storage.buckets (id, name) values ('other', 'other')")

    def put(role, sub, name, bucket="covers"):
        query = f"insert into storage.objects (bucket_id, name) values ('{bucket}', '{name}')"
        return as_role(db_url, role, f"{query} returning name", sub)

    mine, theirs = f"{pg.OWNER}/a.jpg", f"{pg.STRANGER}/a.jpg"
    assert put("authenticated", pg.OWNER, mine) == [(mine,)]
    for role, sub, name, bucket in (
        ("authenticated", pg.OWNER, theirs, "covers"),
        ("authenticated", pg.OWNER, "a.jpg", "covers"),
        ("authenticated", pg.OWNER, f"x/{mine}", "covers"),
        ("authenticated", pg.OWNER, f"{pg.OWNER}x/a.jpg", "covers"),
        ("authenticated", pg.OWNER, mine, "other"),
        ("authenticated", pg.STRANGER, mine, "covers"),
        ("authenticated", pg.STRANGER, theirs, "covers"),  # not even the own folder
        ("anon", None, mine, "covers"),
    ):
        with pytest.raises(REFUSED):
            put(role, sub, name, bucket)

    # These refuse by finding nothing.
    for name, bucket in ((theirs, "covers"), (mine, "other")):
        admin.execute(
            "insert into storage.objects (bucket_id, name) values (%s, %s)", (bucket, name)
        )
    touch = "update storage.objects set name = name returning bucket_id, name"
    for query in ("select bucket_id, name from storage.objects", touch):
        assert as_role(db_url, "authenticated", query, pg.OWNER) == [("covers", mine)]
        assert as_role(db_url, "authenticated", query, pg.STRANGER) == []
        assert as_role(db_url, "anon", query) == []
    with pytest.raises(REFUSED):  # Nor can a photo be moved into another folder.
        as_role(db_url, "authenticated", f"update storage.objects set name = '{theirs}'", pg.OWNER)
    drop = "delete from storage.objects returning bucket_id, name"
    assert as_role(db_url, "authenticated", drop, pg.STRANGER) == []
    assert as_role(db_url, "anon", drop) == []
    assert as_role(db_url, "authenticated", drop, pg.OWNER) == [("covers", mine)]


def test_photos_of_book(owner, admin):
    first, akira = row(photo=True), row("Akira")
    save(owner, first, akira)
    assert photos(owner) == {"Dune": [path(first)], "Akira": []}

    # Several copies, also in one save, and one whose photo could not be kept.
    more = [row(photo=n != 2, duplicate_action="add_copy") for n in range(5)]
    assert results(save(owner, *more)) == ["copies_added"] * 5
    all_paths = [path(item) for item in (first, *more) if item is not more[2]]
    assert photos(owner)["Dune"] == all_paths

    assert results(save(owner, first, *more)) == ["already_saved"] * 6
    assert photos(owner) == {"Dune": all_paths, "Akira": []}
    assert books(admin).fetchall()[1][1] == 6

    # The other answers that hold a Book have them too.
    conflict = save(owner, row()).json()["error"]["items"][0]["book"]
    assert conflict["photos"] == all_paths
    edited = owner.patch(f"/api/books/{conflict['id']}", json={"copies": 9}).json()
    assert edited["photos"] == all_paths


def test_retry_brings_the_photo(owner):
    """The first answer was lost, and the upload before it had failed."""
    item = row(photo=False)
    save(owner, item)
    assert results(save(owner, {**item, "photo": True})) == ["already_saved"]
    assert photos(owner) == {"Dune": [path(item)]}
    save(owner, {**item, "photo": False})
    assert photos(owner) == {"Dune": [path(item)]}


def test_path_holds_the_receipt_only(owner, owner_db, admin):
    """However it is written, the path is the one that the browser uses."""
    item = row(photo=True)
    save(owner, {**item, "receipt": "{" + item["receipt"].upper() + "}"})
    assert photos(owner) == {"Dune": [path(item)]}
    for receipt in ("../x", f"{uuid4()}/../x"):
        assert save(owner, row("Akira", photo=True, receipt=receipt)).status_code == 422
        with pytest.raises(Exception, match="invalid_input|internal_error"):
            owner_db.rpc("save_books", {"p_items": [row("Akira", photo=True, receipt=receipt)]})
    assert len(photos(owner)) == 1


def test_history(owner, admin):
    first, second = row(photo=True), row(photo=True, duplicate_action="add_copy")
    save(owner, first)
    save(owner, second)
    id = admin.execute("select id from books").fetchone()[0]
    assert owner.delete(f"/api/books/{id}").status_code == 204
    found = admin.execute(
        "select action, before_record -> 'photos', after_record -> 'photos' from history"
        " order by created_at"
    ).fetchall()
    one, two = [path(first)], [path(first), path(second)]
    assert found == [("created", None, one), ("copies_added", one, two), ("deleted", two, None)]
    # A Book saved again under the same name does not get the old photos back.
    save(owner, row())
    assert photos(owner) == {"Dune": []}
