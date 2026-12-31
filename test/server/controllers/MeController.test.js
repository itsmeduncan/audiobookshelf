const { expect } = require('chai')
const { Sequelize } = require('sequelize')
const sinon = require('sinon')

const Database = require('../../../server/Database')
const MeController = require('../../../server/controllers/MeController')
const Logger = require('../../../server/Logger')

describe('MeController.getLibraryBacklog', () => {
  let library
  let user

  const createUser = async (username, permissions = {}) => {
    const created = await Database.userModel.create({
      username,
      type: 'user',
      isActive: true,
      permissions: { ...Database.userModel.getDefaultPermissionsForUserType('user'), ...permissions }
    })
    created.mediaProgresses = []
    return created
  }

  const createBook = async (title, duration, { libraryId = library.id, ...book } = {}) => {
    const created = await Database.bookModel.create({ title, duration, explicit: false, audioFiles: [], tags: [], narrators: [], genres: [], chapters: [], ...book })
    await Database.libraryItemModel.create({ path: `/test/${title}`, isFile: false, libraryFiles: [], mediaId: created.id, mediaType: 'book', libraryId })
    return created
  }

  const setProgress = (book, currentTime, isFinished = false, userId = user.id) => Database.mediaProgressModel.create({ mediaItemId: book.id, mediaItemType: 'book', userId, currentTime, isFinished, duration: book.duration })

  const getBacklog = async (reqUser = user, id = library.id) => {
    const res = { json: sinon.spy(), sendStatus: sinon.spy(), send: sinon.spy() }
    res.status = sinon.stub().returns(res)
    await MeController.getLibraryBacklog({ user: reqUser, params: { id } }, res)
    return res
  }

  beforeEach(async () => {
    global.ServerSettings = {}
    Database.sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    Database.sequelize.uppercaseFirst = (str) => (str ? `${str[0].toUpperCase()}${str.substr(1)}` : '')
    await Database.buildModels()

    library = await Database.libraryModel.create({ name: 'Books', mediaType: 'book' })
    user = await createUser('listener')
    sinon.stub(Logger, 'warn')
  })

  afterEach(async () => {
    sinon.restore()
    await Database.sequelize.sync({ force: true })
  })

  it('returns zeros for an empty library', async () => {
    const res = await getBacklog()
    expect(res.json.firstCall.args[0]).to.deep.equal({ numUnfinished: 0, remainingDuration: 0 })
  })

  it('sums the remaining time of not started and started books, and skips finished books', async () => {
    await createBook('Not Started', 1000)
    await setProgress(await createBook('Started', 500), 200)
    await setProgress(await createBook('Finished', 700), 700, true)

    const res = await getBacklog()
    expect(res.json.firstCall.args[0]).to.deep.equal({ numUnfinished: 2, remainingDuration: 1300 })
  })

  it('does not count books without audio or subtract time past the end of a book', async () => {
    await createBook('Ebook', 0)
    await createBook('No Duration', null)
    await setProgress(await createBook('Past The End', 100), 150)
    await createBook('Not Started', 1000)

    const res = await getBacklog()
    expect(res.json.firstCall.args[0]).to.deep.equal({ numUnfinished: 2, remainingDuration: 1000 })
  })

  it('ignores other libraries and the progress of other users', async () => {
    const otherLibrary = await Database.libraryModel.create({ name: 'Other', mediaType: 'book' })
    const otherUser = await createUser('other')
    await createBook('Other Library', 5000, { libraryId: otherLibrary.id })
    await setProgress(await createBook('Finished By Other', 1000), 1000, true, otherUser.id)

    const res = await getBacklog()
    expect(res.json.firstCall.args[0]).to.deep.equal({ numUnfinished: 1, remainingDuration: 1000 })
  })

  it('does not count books the user cannot access', async () => {
    const restricted = await createUser('restricted', { accessExplicitContent: false, accessAllTags: false, itemTagsSelected: ['allowed'], selectedTagsNotAccessible: false })
    await createBook('Allowed', 100, { tags: ['allowed'] })
    await createBook('Explicit', 1000, { tags: ['allowed'], explicit: true })
    await createBook('Other Tag', 1000, { tags: ['other'] })

    const res = await getBacklog(restricted)
    expect(res.json.firstCall.args[0]).to.deep.equal({ numUnfinished: 1, remainingDuration: 100 })
  })

  it('returns 403 when the user cannot access the library', async () => {
    const res = await getBacklog(await createUser('no-libraries', { accessAllLibraries: false, librariesAccessible: [] }))
    expect(res.sendStatus.calledOnceWithExactly(403)).to.be.true
    expect(res.json.called).to.be.false
  })

  it('returns 404 when the library does not exist', async () => {
    const res = await getBacklog(user, 'missing')
    expect(res.status.calledOnceWithExactly(404)).to.be.true
  })

  it('returns 400 for a podcast library', async () => {
    const podcasts = await Database.libraryModel.create({ name: 'Podcasts', mediaType: 'podcast' })
    const res = await getBacklog(user, podcasts.id)
    expect(res.status.calledOnceWithExactly(400)).to.be.true
  })
})
