using AutoMapper;
using CanvasBid.Data.Repositories;
using CanvasBid.DTOS.BidDtos;
using CanvasBid.Models;
using CanvasBid.Services.Implementations;

namespace CanvasBid.Services;

public class BidService : IBidService
{
    private readonly IBidRepository _bidRepository;
    private readonly IArtworkRepository _artworkRepository;
    private readonly IUserRepository _userRepository;
    private readonly INotificationService _notificationService;
    private readonly SignalRNotificationService _signalRNotificationService;
    private readonly IMapper _mapper;

    public BidService(
        IBidRepository bidRepository,
        IArtworkRepository artworkRepository,
        IUserRepository userRepository,
        INotificationService notificationService,
        SignalRNotificationService signalRNotificationService,
        IMapper mapper)
    {
        _bidRepository = bidRepository;
        _artworkRepository = artworkRepository;
        _userRepository = userRepository;
        _notificationService = notificationService;
        _signalRNotificationService = signalRNotificationService;
        _mapper = mapper;
    }

    public async Task<decimal> GetHighestBidAsync(int artworkId)
    {
        var highestBidAmount = await _bidRepository.GetHighestBidAmountAsync(artworkId);
        if (highestBidAmount > 0)
        {
            return highestBidAmount;
        }

        var artwork = await _artworkRepository.GetByIdAsync(artworkId);
        return artwork?.StartingPrice ?? 0m;
    }

    public async Task<BidHistoryDto?> GetBidHistoryAsync(int artworkId)
    {
        var artwork = await _artworkRepository.GetByIdAsync(artworkId);
        if (artwork == null)
        {
            return null;
        }

        var bids = await _bidRepository.GetBidHistoryAsync(artworkId);
        var bidDtos = _mapper.Map<List<BidDto>>(bids);

        return new BidHistoryDto
        {
            ArtworkId = artwork.Id,
            ArtworkTitle = artwork.Title,
            Bids = bidDtos
        };
    }

    public async Task<bool> PlaceBidAsync(CreateBidDto bidDto, int bidderId)
    {
        var artwork = await _artworkRepository.GetByIdAsync(bidDto.ArtworkId);
        if (artwork == null)
        {
            Console.WriteLine("REJECTED: Artwork not found.");
            return false;
        }

        if (artwork.Status == ArtworkStatus.Rejected || artwork.Status == ArtworkStatus.Pending)
        {
            Console.WriteLine($"REJECTED: Artwork status is {artwork.Status}.");
            return false;
        }

        var now = DateTime.UtcNow;
        if (now < artwork.AuctionStartTime || now >= artwork.AuctionEndTime)
        {
            Console.WriteLine($"REJECTED: Time mismatch. UTC Now: {now}, Start: {artwork.AuctionStartTime}, End: {artwork.AuctionEndTime}");
            return false;
        }

        var isValidBid = await _bidRepository.BidExceedsMinimumAsync(artwork.Id, bidDto.Amount);
        if (!isValidBid)
        {
            Console.WriteLine($"REJECTED: Bid amount {bidDto.Amount} is too low.");
            return false;
        }

        var previousHighest = await _bidRepository.GetHighestBidAsync(artwork.Id);
        if (previousHighest != null)
        {
            previousHighest.IsOutbid = true;
            _bidRepository.Update(previousHighest);

            if (previousHighest.BidderId != bidderId)
            {
                await _notificationService.SendNotificationAsync(previousHighest.BidderId,
                    $"You have been outbid on '{artwork.Title}'.");
            }
        }

        var bid = new Bid
        {
            ArtworkId = artwork.Id,
            BidderId = bidderId,
            Amount = bidDto.Amount,
            BiddingTime = now,
            IsOutbid = false
        };

        await _bidRepository.AddAsync(bid);

        if (artwork.Status == ArtworkStatus.Approved)
        {
            artwork.Status = ArtworkStatus.Active;
            _artworkRepository.Update(artwork);
        }

        await _bidRepository.SaveChangesAsync();

        var bidder = await _userRepository.GetByIdAsync(bidderId);
        var bidderName = bidder?.UserName ?? "Bidder";
        var totalBids = await _bidRepository.GetBidCountAsync(artwork.Id);

        await _signalRNotificationService.SendBidUpdateAsync(artwork.Id, bidderId, bidderName, bid.Amount, totalBids);
        return true;
    }
}
