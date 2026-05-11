using CanvasBid.SignalR;
using Microsoft.AspNetCore.SignalR;

namespace CanvasBid.Services.Implementations;

public class SignalRNotificationService
{
    private readonly IHubContext<AuctionHub> _hubContext;

    public SignalRNotificationService(IHubContext<AuctionHub> hubContext)
    {
        _hubContext = hubContext;
    }

    public async Task SendBidUpdateAsync(int auctionId, int bidderId, string bidderName, decimal amount, int totalBids)
    {
        await _hubContext.Clients.Group($"auction_{auctionId}")
            .SendAsync("NewBidPlaced", new 
            { 
                auctionId = auctionId, 
                bidderId = bidderId,
                bidderName = bidderName,
                amount = amount,
                bidTime = DateTime.UtcNow,
                totalBids = totalBids,
                message = $"{bidderName} bid ${amount:F2}"
            });

        await _hubContext.Clients.All
            .SendAsync("BidUpdate", new
            {
                auctionId = auctionId,
                currentBid = amount,
                highestBidder = bidderName
            });
    }

    public async Task SendAuctionEndNotificationAsync(int auctionId, int? winnerId, string? winnerName, decimal finalPrice)
    {
        await _hubContext.Clients.Group($"auction_{auctionId}")
            .SendAsync("AuctionClosed", new 
            { 
                auctionId = auctionId, 
                winnerId = winnerId,
                winnerName = winnerName,
                finalPrice = finalPrice,
                message = $"Auction ended! Winner: {winnerName} at ${finalPrice:F2}" 
            });
    }
}
