const Database = require('better-sqlite3')
const path = require('path')
const logger = require('./logger')



const dbPath = path.resolve(__dirname, "..", "..", "..", process.env.DB_PATH)

let db;

const connectDb = () => {
    try {
        //Initialize new Database Instance Connection
        db = new Database(dbPath)


        //Enabling WAL mode for concurrent workers of BullMQ
        // Without this concurrent BullMQ workers might cause "database is locked" errors during write operations.
        db.pragma("journal_mode= WAL")

        // Wait up to 5 seconds if DB is busy before throwing error
        db.pragma("busy_timeout = 5000")


        //Using Pino for Logging, Configuration can be found in logger.js file.
        logger.info({dbPath}, "SQLite Connection Successfull")
        return db
    } catch (error) {
        logger.fatal({error: error.message, dbPath}, "SQLite connection failed")
        process.exit(1)
    }
}


const getDb = () => {
    if(!db){
        throw new Error("Database not initialized. Call connectDb() first.")
    }

    return db
}

module.exports = {connectDb, getDb}