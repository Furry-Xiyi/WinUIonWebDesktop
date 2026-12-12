const { test } = require('node:test')
const assert = require('node:assert/strict')
const { notificationPayload, buildNotificationXml, parseNotificationActivation } = require('../contract.cjs')

const base = { Title: 'Fish & Chips <demo>', Body: 'A "preview" & quote', LaunchUrl: '#/appnotification' }
const survey = { Ratings: ['Poor', 'Fair', 'Neutral', 'Good', 'Great'], Placeholder: 'Type & comment', Submit: 'Submit' }
const progress = { Title: 'File progress', Status: 'Working…', Value: 0.6, ValueText: '60%' }

test('trusted typed input produces native ToastGeneric markup, not arbitrary renderer XML', () => {
  const xml = buildNotificationXml(notificationPayload({ ...base, Survey: survey }))
  assert.match(xml, /Fish &amp; Chips &lt;demo&gt;/)
  assert.match(xml, /id="satisfaction" type="selection" defaultInput="3"/)
  assert.match(xml, /id="comment" type="text" placeHolderContent="Type &amp; comment"/)
  assert.match(xml, /arguments="galleryAction=submit-survey" activationType="foreground"/)
  assert.equal((xml.match(/<selection /g) || []).length, 5)
  assert.match(buildNotificationXml(notificationPayload({ ...base, Progress: progress })), /<progress title="File progress" value="0.6" status="Working…" valueStringOverride="60%"\/>/)
  assert.match(buildNotificationXml(notificationPayload({ ...base, CircularLogo: true, Sound: 'Reminder' }), {logo:'file:///a%20b.png', hero:'file:///hero.jpg'}), /placement="appLogoOverride" hint-crop="circle"/)
  assert.match(buildNotificationXml(notificationPayload({ ...base, Sound: 'Reminder' })), /src="ms-winsoundevent:Notification.Reminder"/)
  assert.equal(notificationPayload({ ...base, Sound: 'file:///unexpected.wav' }), null)
  assert.equal(notificationPayload({ ...base, Progress: { ...progress, Value: 2 } }), null)
  assert.equal(notificationPayload({ ...base, Progress: progress, Survey: survey }), null)
  assert.equal(notificationPayload({ ...base, Survey: survey, LaunchUrl: '#/home' }), null)
  assert.equal(notificationPayload({ ...base, Survey: { ...survey, Ratings: ['one'] } }), null)
})

test('activation is route-confined and only returns validated survey input', () => {
  assert.deepEqual(parseNotificationActivation({ arguments: 'galleryRoute=%23%2Fappnotification' }), { Route: '#/appnotification' })
  assert.equal(parseNotificationActivation({ arguments: 'galleryRoute=https%3A%2F%2Fexample.invalid' }), null)
  assert.deepEqual(parseNotificationActivation({ arguments: 'galleryAction=submit-survey', userInputs: { satisfaction: '4', comment: '<keep plain text>' } }), {
    Route: '#/appnotification', Survey: { Rating: 4, Comment: '<keep plain text>' },
  })
  assert.equal(parseNotificationActivation({ arguments: 'galleryAction=submit-survey', userInputs: { satisfaction: '9' } }), null)
  assert.equal(parseNotificationActivation({ arguments: 'galleryAction=submit-survey', userInputs: { satisfaction: '3', comment: 'x'.repeat(800) } }).Survey.Comment.length, 500)
})
