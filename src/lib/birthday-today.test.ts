import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { birthdayCardReport, birthdayCardsToSend, birthdayRequestReply, claimKey, todaysBirthdayReport, type BirthdayPerson } from "./birthday-job.ts";
import { nextBirthdayCard, differentBirthdayCard, reportContactBirthdays } from "./birthday-desk.ts";

describe("today's birthday report", () => {
  it("uses the advisor date and a real claim, and does not guess a send", async () => {
    const people: BirthdayPerson[] = [
      { contactId: "1", name: "Ada Sample", email: "ada@example.invalid", birthday: "1990-11-23", unsubscribed: false },
      { contactId: "2", name: "Bea Sample", email: "bea@example.invalid", birthday: "1991-01-02", unsubscribed: false },
      { contactId: "3", name: "Cal Sample", email: "cal@example.invalid", birthday: "1980-11-23", unsubscribed: false },
    ];
    const now = new Date("2026-11-23T15:00:00Z");
    const report = todaysBirthdayReport({
      advisorId: 7,
      people,
      claims: [{ key: claimKey(7, "1", "2026"), status: "accepted" }, { key: claimKey(7, "3", "2026"), status: "failed" }],
      now,
      timeZone: "America/Toronto",
      feb29: "skip",
    });
    assert.equal(report.date, "2026-11-23");
    assert.deepEqual(report.people.map((person) => [person.name, person.card]), [
      ["Ada Sample", "accepted"],
      ["Cal Sample", "failed"],
    ]);
    assert.equal(birthdayCardReport(null), "not sent");
    assert.equal(birthdayCardReport("claimed"), "uncertain");
    assert.equal(birthdayCardReport("unknown"), "uncertain");
    assert.equal(birthdayCardReport("delivered"), "delivered");
    const nextDay = todaysBirthdayReport({ advisorId: 7, people, claims: [], now: new Date("2026-11-24T15:00:00Z"), timeZone: "America/Toronto", feb29: "skip" });
    assert.equal(nextDay.people.length, 0);
    const due = birthdayCardsToSend({ advisorId: 7, people, claims: [], now, timeZone: "America/Toronto", feb29: "skip" });
    assert.deepEqual(due.send.map((person) => person.name), ["Ada Sample", "Cal Sample"]);
    const repeat = birthdayCardsToSend({
      advisorId: 7,
      people,
      claims: [{ key: claimKey(7, "1", "2026"), status: "accepted" }],
      now,
      timeZone: "America/Toronto",
      feb29: "skip",
    });
    assert.deepEqual(repeat.send.map((person) => person.name), ["Cal Sample"]);
    assert.deepEqual(repeat.already.map((person) => person.name), ["Ada Sample"]);
    const reply = birthdayRequestReply({
      today: ["Ada Sample", "Cal Sample"],
      sent: ["Cal Sample"],
      already: ["Ada Sample"],
      blocked: [],
    });
    assert.match(reply, /Ada Sample, Cal Sample have a birthday today/);
    assert.match(reply, /Sent the birthday card to Cal Sample/);
    assert.match(reply, /did not send it again/);
    assert.doesNotMatch(reply, /isolated test copy/);
    assert.doesNotMatch(reply, /does not send mail/);
    const cards = [
      { title: "Birthday Wishes", message: "Wishing you a good year.", image: "/cards/birthday.jpg" },
      { title: "Birthday Note", message: "Happy birthday.", image: "/cards/birthday.jpg" },
      { title: "Garden Birthday", message: "Have a bright birthday.", image: "/cards/garden.jpg" },
      { title: "Thank You", message: "Thank you." },
    ];
    assert.equal(nextBirthdayCard(cards, [])?.title, "Birthday Wishes");
    assert.equal(nextBirthdayCard(cards, ["Birthday Wishes"])?.title, "Garden Birthday");
    assert.equal(nextBirthdayCard([
      { title: "Birthday Wishes", message: "Wishing you a good year.", image: "/cards/birthday.jpg" },
      { title: "Milestone Anniversary", message: "Another year together.", image: "/cards/anniversary.jpg" },
      { title: "Thank You", message: "Thank you.", image: "/cards/thankyou.jpg" },
      { title: "Birthday Note", message: "Happy birthday.", image: "/cards/birthday.jpg" },
    ], ["Birthday Wishes"]), null);
    assert.equal(nextBirthdayCard(cards, ["Birthday Wishes", "Birthday Note"])?.title, "Garden Birthday");
    assert.equal(nextBirthdayCard(cards, ["Birthday Wishes", "Garden Birthday"]), null);
    assert.equal(nextBirthdayCard([
      { title: "Birthday Wishes", message: "Wishing you a good year.", image: "/cards/birthday.jpg" },
      { title: "Birthday Note", message: "The same picture.", image: "/cards/birthday.jpg" },
      { title: "Milestone Anniversary", message: "Another year together.", image: "/cards/anniversary.jpg" },
      { title: "Sunny Birthday", message: "A different birthday card.", image: "/api/cards/9?v=2" },
    ], ["Birthday Wishes"])?.title, "Sunny Birthday");
    assert.equal(nextBirthdayCard([
      { title: "Birthday Wishes", message: "Wishing you a good year.", image: "/cards/birthday.jpg" },
      { title: "Sunny Birthday", message: "A different birthday card.", image: "/api/cards/9?v=2" },
    ], ["Birthday Wishes", "Sunny Birthday"]), null);
    assert.equal(nextBirthdayCard([{ title: "Hello", message: "Happy birthday, friend.", image: "/api/cards/4?v=2" }], ["Birthday Wishes"])?.title, "Hello");
    assert.equal(nextBirthdayCard([{ title: "Hello", message: "Happy birthday, friend.", image: "/api/cards/4?v=2" }], ["Hello"]), null);
    const samePicture = [
      { title: "Birthday Wishes", message: "Wishing you a good year.", image: "/cards/birthday.jpg" },
      { title: "Birthday Note", message: "Happy birthday.", image: "/cards/birthday.jpg" },
      { title: "Sunny Birthday", message: "Dear [Contact Name],\n\nA different picture.", image: "/api/cards/9?v=2" },
    ];
    assert.equal(differentBirthdayCard(samePicture, { title: "Birthday Wishes", image: "/cards/birthday.jpg" })?.title, "Sunny Birthday");
    assert.equal(differentBirthdayCard(samePicture, { title: "Birthday Note", image: "/cards/birthday.jpg" })?.title, "Sunny Birthday");
    const sql = {
      async query(text: string) {
        if (text.startsWith("select advisor_id")) return [{ advisor_id: 7 }];
        if (text.includes("from birthday_settings")) return [{ timezone: "America/Toronto", feb29: "skip", enabled: false, template_version: 1, confirmed_version: 1, card_title: "", source: "" }];
        if (text.includes("from contacts")) return [{ id: 4, full_name: "Nastaran Sample", email: "n@example.invalid", birthday: "1990-12-06", tags: "" }, { id: 5, full_name: "Other Sample", email: "o@example.invalid", birthday: "1990-01-02", tags: "" }];
        if (text.includes("from saved_cards")) return [{ id: 1, title: "Birthday Wishes", message: "Happy birthday." }];
        if (text.includes("from birthday_notices")) return [];
        if (text.includes("from messages")) return [];
        return [];
      },
    };
    const listed = await reportContactBirthdays(sql, 7, "today", new Date("2026-12-06T18:00:00Z"));
    assert.match(listed, /Today's birthdays, 2026-12-06/);
    assert.match(listed, /Nastaran Sample: not sent/);
    assert.doesNotMatch(listed, /Other Sample/);
    assert.doesNotMatch(listed, /No birthday record was loaded/);
  });
});
