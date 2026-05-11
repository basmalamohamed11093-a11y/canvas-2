import { useEffect, useMemo, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { HubConnectionBuilder, LogLevel } from '@microsoft/signalr'
import api, { SIGNALR_BASE_URL } from '../lib/api.js'
import { formatDateTime, formatMoney } from '../lib/format.js'
import StatusBadge from '../components/StatusBadge.jsx'
import { useAuth } from '../hooks/useAuth.js'

export default function ArtworkDetails() {
  const { id } = useParams()
  const artworkId = Number(id)
  const { user, token } = useAuth()
  const [artwork, setArtwork] = useState(null)
  const [history, setHistory] = useState(null)
  const [highest, setHighest] = useState(null)
  const [notice, setNotice] = useState('')
  const [bidAmount, setBidAmount] = useState('')
  const [activity, setActivity] = useState([])
  const [chat, setChat] = useState([])
  const [chatMessage, setChatMessage] = useState('')
  const [auctionStatus, setAuctionStatus] = useState(null)
  const [watchlistItem, setWatchlistItem] = useState(null)
  const [watchPrefs, setWatchPrefs] = useState({ notifyOnNewBid: true, notifyOnAuctionEnding: true })
  const connectionRef = useRef(null)

  const isBuyer = user?.role === 'Buyer'

  const highestBid = useMemo(() => {
    if (highest && typeof highest.highestBid === 'number') return highest.highestBid
    if (auctionStatus?.currentBid) return auctionStatus.currentBid
    return artwork?.initialPrice || 0
  }, [highest, auctionStatus, artwork])

  useEffect(() => {
    let active = true

    async function load() {
      try {
        const [artworkData, historyData, highestData] = await Promise.all([
          api.getArtwork(artworkId),
          api.getBidHistory(artworkId),
          api.getHighestBid(artworkId),
        ])
        if (active) {
          setArtwork(artworkData)
          setHistory(historyData)
          setHighest(highestData)
          setNotice('')
        }
      } catch (error) {
        if (active) {
          setNotice(error.message)
        }
      }
    }

    if (Number.isFinite(artworkId)) {
      load()
    }

    return () => {
      active = false
    }
  }, [artworkId])

  useEffect(() => {
    if (!token || !isBuyer) return

    api
      .getWatchlist(token)
      .then((items) => {
        const match = (items || []).find((item) => item.artworkId === artworkId)
        setWatchlistItem(match || null)
        if (match) {
          setWatchPrefs({
            notifyOnNewBid: match.notifyOnNewBid,
            notifyOnAuctionEnding: match.notifyOnAuctionEnding,
          })
        }
      })
      .catch(() => {})
  }, [token, artworkId, isBuyer])

  useEffect(() => {
    if (!artworkId) return

    let active = true
    const connection = new HubConnectionBuilder()
      .withUrl(`${SIGNALR_BASE_URL}/auctionHub`, {
        accessTokenFactory: () => token || '',
      })
      .withAutomaticReconnect()
      .configureLogging(LogLevel.Warning)
      .build()

    const addActivity = (message) => {
      setActivity((prev) => [{ message, time: new Date().toISOString() }, ...prev].slice(0, 6))
    }

    connection.on('NewBidPlaced', (payload) => {
      if (payload?.auctionId === artworkId) {
        addActivity(payload.message)
        setHighest({ highestBid: payload.amount })
        api.getBidHistory(artworkId).then(setHistory).catch(() => {})
      }
    })

    connection.on('AuctionEnding', (payload) => {
      addActivity(payload.message)
    })

    connection.on('AuctionClosed', (payload) => {
      addActivity(payload.message)
    })

    connection.on('UserJoined', (payload) => {
      addActivity(payload.message)
    })

    connection.on('UserLeft', (payload) => {
      addActivity(payload.message)
    })

    connection.on('ReceiveMessage', (payload) => {
      setChat((prev) => [...prev, payload])
    })

    connection.on('AuctionStatus', (payload) => {
      setAuctionStatus(payload)
    })

    connection.on('Error', (message) => {
      addActivity(message)
    })

    connection
      .start()
      .then(async () => {
        if (!active) return
        await connection.invoke('JoinAuction', artworkId)
        await connection.invoke('GetAuctionStatus', artworkId)
      })
      .catch(() => {
        if (active) setNotice('Live updates are unavailable.')
      })

    connectionRef.current = connection

    return () => {
      active = false
      connection.invoke('LeaveAuction', artworkId).catch(() => {})
      connection.stop().catch(() => {})
    }
  }, [artworkId, token])

  const handlePlaceBid = async (event) => {
    event.preventDefault()
    setNotice('')

    if (!token || !user) {
      setNotice('Sign in as a buyer to place a bid.')
      return
    }

    const amount = Number(bidAmount)
    if (!amount || amount < 10) {
      setNotice('Bid must be at least $10.')
      return
    }

    try {
      await api.placeBid({ artworkId, amount }, token)
      setBidAmount('')
      // The backend BidService will now correctly broadcast NewBidPlaced
      // which will be caught by the useEffect listener to update highest bid and history automatically.
    } catch (error) {
      setNotice(error.message)
    }
  }

  const handleWatchlistToggle = async () => {
    if (!token) {
      setNotice('Sign in as a buyer to use the watchlist.')
      return
    }

    try {
      if (watchlistItem) {
        await api.removeFromWatchlist(artworkId, token)
        setWatchlistItem(null)
      } else {
        await api.addToWatchlist(
          {
            artworkId,
            notifyOnNewBid: watchPrefs.notifyOnNewBid,
            notifyOnAuctionEnding: watchPrefs.notifyOnAuctionEnding,
          },
          token
        )
        const items = await api.getWatchlist(token)
        const match = (items || []).find((item) => item.artworkId === artworkId)
        setWatchlistItem(match || null)
      }
    } catch (error) {
      setNotice(error.message)
    }
  }

  const handleSendMessage = async () => {
    if (!chatMessage.trim()) return
    const connection = connectionRef.current
    if (!connection || connection.state !== 'Connected') {
      setNotice('Cannot send message: Live room is disconnected.')
      return
    }
    await connection.invoke('SendMessage', artworkId, user?.username || 'Guest', chatMessage)
    setChatMessage('')
  }

  if (!artwork) {
    return <div className="notice warning">Loading artwork details...</div>
  }

  return (
    <div className="stack">
      {notice && <div className="notice error">{notice}</div>}
      <div className="split">
        <div className="panel">
          <img src={artwork.imageUrl} alt={artwork.title} style={{ borderRadius: '20px', marginBottom: '16px' }} />
          <div className="section-title" style={{ marginTop: '8px', marginBottom: '8px' }}>
            {artwork.title}
          </div>
          <div style={{ fontSize: '16px', fontWeight: '600', color: 'var(--teal)', marginBottom: '12px' }}>
            by {artwork.artistName}
          </div>
          <p className="helper" style={{ marginBottom: '16px', lineHeight: '1.6' }}>
            {artwork.description}
          </p>
          <div className="list" style={{ marginBottom: '16px', gap: '8px' }}>
            <div className="list-item" style={{ padding: '12px' }}>
              <StatusBadge status={artwork.status} />
              <span className="tag" style={{ fontSize: '11px' }}>
                {artwork.category}
              </span>
            </div>
            {artwork.tags && (
              <div className="list-item" style={{ padding: '12px' }}>
                <div className="helper">Tags: {artwork.tags}</div>
              </div>
            )}
          </div>
          <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
            <div style={{
              background: 'linear-gradient(135deg, rgba(44, 122, 123, 0.1) 0%, rgba(44, 122, 123, 0.05) 100%)',
              padding: '14px',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid rgba(44, 122, 123, 0.2)'
            }}>
              <div className="helper" style={{ marginBottom: '4px' }}>Current bid</div>
              <div style={{ fontSize: '20px', fontWeight: '700', color: 'var(--teal)' }}>
                {formatMoney(highestBid)}
              </div>
            </div>
            <div style={{
              background: 'linear-gradient(135deg, rgba(244, 183, 64, 0.1) 0%, rgba(244, 183, 64, 0.05) 100%)',
              padding: '14px',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid rgba(244, 183, 64, 0.2)'
            }}>
              <div className="helper" style={{ marginBottom: '4px' }}>Ends in</div>
              <div style={{ fontSize: '16px', fontWeight: '600', color: 'var(--ink)' }}>
                {formatDateTime(artwork.auctionEndTime)}
              </div>
            </div>
          </div>
        </div>

        <div className="panel stack">
          <div style={{ paddingBottom: '16px', borderBottom: '1px solid rgba(31, 29, 26, 0.1)' }}>
            <div className="section-title" style={{ margin: '0 0 6px' }}>Place your bid</div>
            <p className="helper">Only buyers can participate in live auctions.</p>
          </div>
          <form className="form" onSubmit={handlePlaceBid} style={{ gap: '12px' }}>
            <div>
              <div className="helper" style={{ marginBottom: '6px', fontWeight: '600' }}>Bid Amount (minimum: $10)</div>
              <input
                className="input"
                placeholder="Enter your bid"
                type="number"
                min="10"
                step="0.01"
                value={bidAmount}
                onChange={(event) => setBidAmount(event.target.value)}
                required
              />
            </div>
            <button className="button primary" type="submit" disabled={!isBuyer} style={{ width: '100%' }}>
              {isBuyer ? '🔨 Place bid' : 'Sign in as Buyer to bid'}
            </button>
          </form>

          <div style={{ paddingTop: '16px', paddingBottom: '16px', borderTop: '1px solid rgba(31, 29, 26, 0.1)', borderBottom: '1px solid rgba(31, 29, 26, 0.1)' }}>
            <div className="card-title" style={{ marginBottom: '12px' }}>Watchlist settings</div>
            <div className="stack" style={{ gap: '10px' }}>
              <label className="helper" style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={watchPrefs.notifyOnNewBid}
                  onChange={(event) =>
                    setWatchPrefs((prev) => ({ ...prev, notifyOnNewBid: event.target.checked }))
                  }
                  style={{ cursor: 'pointer' }}
                />
                <span>Get alerts on new bids</span>
              </label>
              <label className="helper" style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={watchPrefs.notifyOnAuctionEnding}
                  onChange={(event) =>
                    setWatchPrefs((prev) => ({ ...prev, notifyOnAuctionEnding: event.target.checked }))
                  }
                  style={{ cursor: 'pointer' }}
                />
                <span>Get alerts when auction ends</span>
              </label>
            </div>
            <button className="button secondary" type="button" onClick={handleWatchlistToggle} style={{ marginTop: '12px', width: '100%' }}>
              {watchlistItem ? '❌ Remove from watchlist' : '🔖 Add to watchlist'}
            </button>
          </div>

          <div style={{ paddingTop: '16px' }}>
            <div className="card-title" style={{ marginBottom: '12px' }}>Live room status</div>
            <div style={{
              background: 'linear-gradient(135deg, rgba(44, 122, 123, 0.1) 0%, rgba(44, 122, 123, 0.05) 100%)',
              padding: '12px',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid rgba(44, 122, 123, 0.2)',
              marginBottom: '12px'
            }}>
              <div className="helper">
                {auctionStatus
                  ? `📊 Status: ${auctionStatus.status} | 💬 Bids: ${auctionStatus.bidCount}`
                  : '🔄 Connecting to live room...'}
              </div>
            </div>
            <div className="list" style={{ maxHeight: '180px', overflow: 'auto', borderRadius: 'var(--radius-sm)', border: '1px solid rgba(31, 29, 26, 0.08)' }}>
              {activity.length === 0 ? (
                <div className="helper" style={{ padding: '12px', textAlign: 'center' }}>No activity yet</div>
              ) : (
                activity.map((item, index) => (
                  <div key={`${item.time}-${index}`} className="helper" style={{ padding: '10px 12px', borderBottom: '1px solid rgba(31, 29, 26, 0.05)', fontSize: '12px' }}>
                    {item.message}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="panel stack">
        <div>
          <div className="section-title">Auction chat room</div>
          <p className="helper">Chat with other bidders in real-time.</p>
        </div>
        <div className="list" style={{ maxHeight: '200px', overflow: 'auto', background: 'rgba(31, 29, 26, 0.02)', borderRadius: 'var(--radius-sm)' }}>
          {chat.length === 0 ? (
            <div className="helper" style={{ padding: '20px', textAlign: 'center' }}>
              💬 No messages yet. Start the conversation!
            </div>
          ) : (
            chat.map((item, index) => (
              <div key={`${item.timestamp}-${index}`} style={{ padding: '10px 12px', borderBottom: '1px solid rgba(31, 29, 26, 0.05)' }}>
                <div className="card-title" style={{ marginBottom: '2px', fontSize: '13px' }}>{item.userName}</div>
                <div className="helper" style={{ fontSize: '12px' }}>{item.message}</div>
              </div>
            ))
          )}
        </div>
        <div className="form-row" style={{ marginTop: '12px' }}>
          <input
            className="input"
            placeholder="Share your thoughts..."
            value={chatMessage}
            onChange={(event) => setChatMessage(event.target.value)}
            onKeyPress={(e) => e.key === 'Enter' && handleSendMessage()}
          />
          <button className="button secondary" type="button" onClick={handleSendMessage} style={{ padding: '0 16px' }}>
            Send
          </button>
        </div>
      </div>

      <div className="panel">
        <div className="section-title" style={{ marginBottom: '16px' }}>Bid history</div>
        {!history?.bids?.length ? (
          <div className="flex-center" style={{ minHeight: '200px', color: 'var(--ink-lighter)' }}>
            No bids placed yet. Be the first bidder!
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="table">
              <thead>
                <tr>
                  <th>Bidder</th>
                  <th>Amount</th>
                  <th>Time</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {history.bids.map((bid) => (
                  <tr key={bid.id}>
                    <td style={{ fontWeight: '600' }}>{bid.bidderName}</td>
                    <td style={{ fontWeight: '700', color: 'var(--teal)' }}>{formatMoney(bid.amount)}</td>
                    <td className="helper">{formatDateTime(bid.biddingTime)}</td>
                    <td>
                      <span className={`badge ${bid.isOutbid ? 'rejected' : 'approved'}`} style={{ fontSize: '10px' }}>
                        {bid.isOutbid ? 'Outbid' : 'Highest'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
